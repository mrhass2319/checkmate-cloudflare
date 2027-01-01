import type { ProbeResult } from "./check-engine";
import type { Monitor } from "./types";
import { discardResponse, publicHttpsEndpoint, readLookupBody } from "./public-lookup-http";

export const DEFAULT_DOH_ENDPOINT = "https://cloudflare-dns.com/dns-query";
const DNS_MEDIA_TYPE = "application/dns-message";
const RECORD_TYPES = { A: 1, AAAA: 28, CNAME: 5, MX: 15, TXT: 16, NS: 2 } as const;
const MAX_MESSAGE = 65_535;
const DNS_ERROR_MESSAGES: Record<number, string> = {
  1: "DNS format error", 2: "DNS server failure", 3: "DNS name does not exist",
  4: "DNS query not implemented", 5: "DNS query refused",
};

function dnsHostname(input: string): string {
  const parsed = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(input) ? input : `https://${input}`);
  const hostname = parsed.hostname.replace(/\.$/, "");
  if (hostname.length > 253 || !hostname.split(".").every(label => /^[a-z\d_-]{1,63}$/i.test(label))) {
    throw new Error("Invalid DNS name");
  }
  return hostname;
}

function queryMessage(hostname: string, type: number): ArrayBuffer {
  const query = new Uint8Array(12 + hostname.length + 2 + 4);
  const header = new DataView(query.buffer);
  // RFC 8484 recommends ID zero; the HTTPS response identifies the query.
  header.setUint16(2, 0x0100);
  header.setUint16(4, 1);
  let offset = 12;
  for (const label of hostname.split(".")) {
    query[offset++] = label.length;
    for (const char of label) query[offset++] = char.charCodeAt(0);
  }
  header.setUint16(offset + 1, type);
  header.setUint16(offset + 3, 1);
  return query.buffer;
}

function readName(message: Uint8Array, start: number, limit = message.length): { name: string; next: number } {
  let offset = start;
  let next: number | undefined;
  let wireLength = 1;
  let jumps = 0;
  const labels: string[] = [];
  while (offset < limit) {
    const length = message[offset++]!;
    if (length === 0) return { name: labels.join(".").toLowerCase(), next: next ?? offset };
    if ((length & 0xc0) === 0xc0) {
      if (offset >= limit || ++jumps > 128) break;
      const pointer = ((length & 0x3f) << 8) | message[offset++]!;
      if (pointer < 12 || pointer >= offset - 2) break;
      next ??= offset;
      limit = offset - 2;
      offset = pointer;
    } else {
      wireLength += length + 1;
      if (length > 63 || wireLength > 255 || offset + length > limit) break;
      const label = String.fromCharCode(...message.subarray(offset, offset + length));
      if (label.includes(".")) break;
      labels.push(label);
      offset += length;
    }
  }
  throw new Error("Invalid DNS response name");
}

type DnsAnswer = string | string[] | { exchange: string; priority: number };
type WireRecord = { type: number; start: number; end: number };

function ipv6Address(view: DataView, start: number) {
  const parts = Array.from({ length: 8 }, (_, index) => view.getUint16(start + index * 2).toString(16));
  let bestStart = -1, bestLength = 1;
  for (let i = 0; i < parts.length;) {
    if (parts[i] !== "0") { i++; continue; }
    let end = i + 1;
    while (parts[end] === "0") end++;
    if (end - i > bestLength) { bestStart = i; bestLength = end - i; }
    i = end;
  }
  return bestStart < 0 ? parts.join(":") : `${parts.slice(0, bestStart).join(":")}::${parts.slice(bestStart + bestLength).join(":")}`;
}

function decodeRecord(message: Uint8Array, view: DataView, record: WireRecord): DnsAnswer {
  const { type, start, end } = record;
  const length = end - start;
  if (type === RECORD_TYPES.A && length === 4) return message.subarray(start, end).join(".");
  if (type === RECORD_TYPES.AAAA && length === 16) return ipv6Address(view, start);
  if (type === RECORD_TYPES.NS || type === RECORD_TYPES.CNAME || (type === RECORD_TYPES.MX && length >= 3)) {
    const mx = type === RECORD_TYPES.MX;
    const { name, next } = readName(message, start + (mx ? 2 : 0), end);
    if (next === end) return mx ? { exchange: name, priority: view.getUint16(start) } : name;
  }
  if (type === RECORD_TYPES.TXT && length) {
    const strings: string[] = [];
    for (let offset = start; offset < end;) {
      const size = message[offset++]!;
      if (offset + size > end) throw new Error("Invalid DNS TXT record");
      strings.push(String.fromCharCode(...message.subarray(offset, offset + size)));
      offset += size;
    }
    return strings;
  }
  throw new Error("Invalid DNS answer");
}

function parseResponse(message: Uint8Array, hostname: string, type: number): { rcode: number; results: DnsAnswer[] } {
  if (message.length < 12) throw new Error("Invalid DNS response header");
  const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
  const flags = view.getUint16(2);
  if (view.getUint16(0) !== 0 || (flags & 0xfa00) !== 0x8000 || view.getUint16(4) !== 1) {
    throw new Error("Invalid or truncated DNS response");
  }
  const question = readName(message, 12);
  if (question.name !== hostname || question.next + 4 > message.length ||
    view.getUint16(question.next) !== type || view.getUint16(question.next + 2) !== 1) {
    throw new Error("DNS response does not match the query");
  }
  let offset = question.next + 4;
  let rcode = flags & 0x0f;
  const answerCount = view.getUint16(6);
  const authorityCount = view.getUint16(8);
  const count = answerCount + authorityCount + view.getUint16(10);
  const byOwner = new Map<string, WireRecord[]>();
  for (let i = 0; i < count; i++) {
    const owner = readName(message, offset);
    offset = owner.next;
    if (offset + 10 > message.length) throw new Error("Invalid DNS record header");
    const rrType = view.getUint16(offset);
    const classCode = view.getUint16(offset + 2);
    const start = offset + 10;
    const end = start + view.getUint16(offset + 8);
    if (end > message.length) throw new Error("Invalid DNS record size");
    if (i < answerCount && classCode === 1 && (rrType === type || rrType === RECORD_TYPES.CNAME)) {
      const records = byOwner.get(owner.name) ?? [];
      records.push({ type: rrType, start, end });
      byOwner.set(owner.name, records);
    }
    if (i >= answerCount + authorityCount && rrType === 41 && owner.name === "") rcode |= message[offset + 4]! << 4;
    offset = end;
  }
  if (offset !== message.length) throw new Error("Unexpected trailing DNS data");
  if (rcode !== 0) return { rcode, results: [] };
  const seen = new Set<string>();
  let owner = hostname;
  while (!seen.has(owner)) {
    seen.add(owner);
    const records = byOwner.get(owner) ?? [];
    const answers = records.filter(record => record.type === type);
    if (answers.length) return { rcode, results: answers.map(record => decodeRecord(message, view, record)) };
    const alias = records.find(record => record.type === RECORD_TYPES.CNAME);
    if (!alias) return { rcode, results: [] };
    owner = decodeRecord(message, view, alias) as string;
  }
  throw new Error("DNS alias loop");
}

export async function checkPublicDns(
  monitor: Pick<Monitor, "url" | "dnsRecordType">,
  endpoint = DEFAULT_DOH_ENDPOINT,
): Promise<ProbeResult> {
  const started = Date.now();
  const elapsed = () => Date.now() - started;
  let hostname: string;
  let url: URL;
  try {
    hostname = dnsHostname(monitor.url);
    url = publicHttpsEndpoint(endpoint);
  } catch {
    return { status: false, code: 5000, responseTime: elapsed(), peerResponded: false, message: "Invalid DNS name or public HTTPS DoH endpoint" };
  }
  const recordType = monitor.dnsRecordType ?? "A";
  if (!Object.hasOwn(RECORD_TYPES, recordType)) {
    return { status: false, code: 5000, responseTime: elapsed(), peerResponded: false, message: "Unsupported DNS record type" };
  }
  const type = RECORD_TYPES[recordType];
  let peerResponded = false;
  try {
    const response = await fetch(url.href, {
      method: "POST",
      headers: { Accept: DNS_MEDIA_TYPE, "Content-Type": DNS_MEDIA_TYPE },
      body: queryMessage(hostname, type),
      redirect: "manual",
      signal: AbortSignal.timeout(8_000),
    });
    peerResponded = true;
    if (!response.ok) {
      discardResponse(response);
      return { status: false, code: 5000, responseTime: elapsed(), peerResponded, message: `DoH provider returned HTTP ${response.status}` };
    }
    if (response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== DNS_MEDIA_TYPE) {
      discardResponse(response);
      throw new Error("Invalid DoH content type");
    }
    const { rcode, results } = parseResponse(await readLookupBody(response, MAX_MESSAGE), hostname, type);
    const resolved = rcode === 0 && results.length > 0;
    return {
      status: resolved, code: resolved ? 200 : 5000, responseTime: elapsed(), peerResponded,
      message: resolved ? "Success" : rcode === 0 ? "No matching DNS records" : DNS_ERROR_MESSAGES[rcode] ?? `DNS error ${rcode}`,
      payload: { hostname, dnsServer: url.host, recordType, resolved, results },
    };
  } catch {
    return { status: false, code: 5000, responseTime: elapsed(), peerResponded, message: peerResponded ? "Invalid or incomplete DoH response" : "Could not reach DoH provider" };
  }
}
