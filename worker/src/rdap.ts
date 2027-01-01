import { parse } from "tldts";
import { discardResponse, publicHttpsEndpoint, readLookupBody } from "./public-lookup-http";

const BOOTSTRAP_URL = "https://data.iana.org/rdap/dns.json";
const BOOTSTRAP_TTL = 24 * 60 * 60_000;
const EXPIRY_TTL = 60 * 60_000;
const NO_EXPIRY_TTL = 10 * 60_000;
const MAX_DOMAINS = 512;
const MAX_BYTES = 512 * 1024;
const TIMEOUT = 8_000;

export interface DomainExpiry {
  domain: string | null;
  expiryDate: string | null;
}

export class RdapProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RdapProviderError";
  }
}

const expiryCache = new Map<string, { expiryDate: string | null; expiresAt: number }>();
let bootstrap: { routes: Map<string, string[]>; expiresAt: number } | undefined;

function internetDomain(input: string): string | null {
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(input) ? input : `https://${input}`);
    const host = url.hostname.replace(/\.$/, "");
    const parsed = parse(host, { extractHostname: false });
    return parsed.isIcann ? parsed.domain : null;
  } catch {
    return null;
  }
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

async function getJson(url: string, signal: AbortSignal, domainResource = false): Promise<unknown> {
  const response = await fetch(url, {
    headers: { Accept: domainResource ? "application/rdap+json, application/json" : "application/json" },
    redirect: "manual",
    signal,
  });
  if (!response.ok && !(domainResource && response.status === 404)) {
    discardResponse(response);
    throw new RdapProviderError(`RDAP provider returned HTTP ${response.status}`);
  }
  const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (type !== "application/json" && type !== "application/rdap+json") {
    discardResponse(response);
    throw new RdapProviderError("RDAP provider did not return JSON");
  }
  const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readLookupBody(response, MAX_BYTES)));
  if (response.status === 404 && object(data)?.errorCode !== 404) {
    throw new RdapProviderError("RDAP provider did not return a valid not-found response");
  }
  if (response.status !== 404 && object(data)?.errorCode !== undefined) {
    throw new RdapProviderError("RDAP provider returned an unexpected error object");
  }
  return data;
}

async function loadBootstrap(): Promise<Map<string, string[]>> {
  try {
    const json = object(await getJson(BOOTSTRAP_URL, AbortSignal.timeout(TIMEOUT)));
    if (!Array.isArray(json?.services)) throw new Error("Missing services");
    const routes = new Map<string, string[]>();
    for (const service of json.services) {
      if (!Array.isArray(service) || !Array.isArray(service[0]) || !Array.isArray(service[1])) continue;
      const endpoints: string[] = [];
      for (const value of service[1]) {
        if (typeof value !== "string") continue;
        try {
          const endpoint = publicHttpsEndpoint(value);
          if (endpoint.search || endpoint.port) continue;
          if (!endpoint.pathname.endsWith("/")) endpoint.pathname += "/";
          endpoints.push(endpoint.href);
          if (endpoints.length === 2) break;
        } catch { /* Skip non-public or non-HTTPS bootstrap entries. */ }
      }
      if (!endpoints.length) continue;
      for (const suffix of service[0]) {
        if (typeof suffix === "string" && /^[a-z\d-]+(?:\.[a-z\d-]+)*$/i.test(suffix)) {
          routes.set(suffix.toLowerCase(), endpoints);
        }
      }
    }
    if (!routes.size) throw new Error("No usable services");
    bootstrap = { routes, expiresAt: Date.now() + BOOTSTRAP_TTL };
    return routes;
  } catch {
    throw new RdapProviderError("Could not load the IANA RDAP bootstrap");
  }
}

async function bootstrapRoutes(): Promise<Map<string, string[]>> {
  if (bootstrap && bootstrap.expiresAt > Date.now()) return bootstrap.routes;
  return loadBootstrap();
}

function extractExpiry(data: unknown, domain: string): string | null {
  const record = object(data);
  if (record?.errorCode === 404) return null;
  if (record?.objectClassName !== "domain") throw new RdapProviderError("RDAP provider returned an invalid domain object");
  const name = record.ldhName ?? record.unicodeName;
  if (name !== undefined) {
    let responseName: string | undefined;
    if (typeof name === "string" && !/[\s/:@?#\\]/.test(name)) {
      try { responseName = new URL(`https://${name}`).hostname.replace(/\.$/, ""); }
      catch { /* Reject malformed names below. */ }
    }
    if (responseName !== domain) throw new RdapProviderError("RDAP provider returned a different domain");
  }
  if (record.events === undefined) return null;
  if (!Array.isArray(record.events)) throw new RdapProviderError("RDAP provider returned invalid events");
  let expiry: number | undefined;
  for (const raw of record.events) {
    const event = object(raw);
    if (event?.eventAction !== "expiration") continue;
    const date = event.eventDate;
    const match = typeof date === "string" && /^(\d{4})-(\d\d)-(\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.exec(date);
    if (!match || typeof date !== "string") {
      throw new RdapProviderError("RDAP provider returned an invalid expiration date");
    }
    const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
    const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
    const timestamp = Date.parse(date);
    if (day < 1 || day > daysInMonth || !Number.isFinite(timestamp)) {
      throw new RdapProviderError("RDAP provider returned an invalid expiration date");
    }
    expiry = Math.max(expiry ?? timestamp, timestamp);
  }
  return expiry === undefined ? null : new Date(expiry).toISOString();
}

export async function lookupDomainExpiry(input: string): Promise<DomainExpiry> {
  const domain = internetDomain(input);
  if (!domain) return { domain: null, expiryDate: null };
  const cached = expiryCache.get(domain);
  if (cached && cached.expiresAt > Date.now()) {
    // Refresh insertion order so eviction favors recently used domains.
    expiryCache.delete(domain);
    expiryCache.set(domain, cached);
    return { domain, expiryDate: cached.expiryDate };
  }
  const routes = await bootstrapRoutes();
  let suffix = domain;
  while (suffix && !routes.has(suffix)) suffix = suffix.includes(".") ? suffix.slice(suffix.indexOf(".") + 1) : "";
  const endpoints = routes.get(suffix);
  if (!endpoints) throw new RdapProviderError("No HTTPS RDAP service is published for this domain");
  const signal = AbortSignal.timeout(TIMEOUT);
  let failure: RdapProviderError | undefined;
  for (const endpoint of endpoints) {
    try {
      const expiryDate = extractExpiry(await getJson(new URL(`domain/${encodeURIComponent(domain)}`, endpoint).href, signal, true), domain);
      expiryCache.delete(domain);
      expiryCache.set(domain, { expiryDate, expiresAt: Date.now() + (expiryDate ? EXPIRY_TTL : NO_EXPIRY_TTL) });
      while (expiryCache.size > MAX_DOMAINS) expiryCache.delete(expiryCache.keys().next().value!);
      return { domain, expiryDate };
    } catch (error) {
      failure = error instanceof RdapProviderError ? error : new RdapProviderError("Could not read the RDAP provider response");
      if (signal.aborted) break;
    }
  }
  throw failure ?? new RdapProviderError("Could not reach an RDAP provider");
}
