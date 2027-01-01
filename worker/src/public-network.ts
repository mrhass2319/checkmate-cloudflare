import type { ProbeResult } from "./check-engine";
import { z } from "zod";

const pingCreated = z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) });
const pingMeasurement = z.object({
  status: z.string(),
  results: z.array(z.object({ result: z.object({
    status: z.string(),
    stats: z.object({ total: z.number().int().positive(), rcv: z.number().int().nonnegative(), avg: z.number().nonnegative().optional() }).optional(),
  }) })).optional(),
});

export function publicHostname(raw: string): string {
  const url = new URL(raw.includes("://") ? raw : `https://${raw.includes(":") && !raw.startsWith("[") ? `[${raw}]` : raw}`);
  const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
    (!hostname.includes(".") && !hostname.includes(":")) || /\.(?:localhost|local|internal)$/i.test(hostname)) {
    throw new Error("Enter a public hostname or IP address without a path");
  }
  if (hostname.includes(":") && !/^[23][0-9a-f]{3}:/i.test(hostname)) throw new Error("IPv6 target is not global unicast");
  if (/^\d+(?:\.\d+){3}$/.test(hostname)) {
    const [a = 0, b = 0] = hostname.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19))) {
      throw new Error("IPv4 target is not public");
    }
  }
  return hostname;
}

export async function checkPublicPort(target: string, port: number | undefined): Promise<ProbeResult> {
  if (!port || port === 25 || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("A TCP port between 1 and 65535 other than 25 is required");
  const hostname = publicHostname(target);
  const { connect } = await import("cloudflare:sockets");
  const started = Date.now();
  let socket: ReturnType<typeof connect> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    socket = connect({ hostname, port });
    void socket.closed.catch(() => {});
    await Promise.race([
      socket.opened,
      new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error("TCP connection timed out")), 5000); }),
    ]);
    return { status: true, code: 200, message: "TCP connection opened", responseTime: Date.now() - started, peerResponded: true };
  } catch {
    return { status: false, code: 5000, message: "TCP connection failed or is restricted by Cloudflare", responseTime: Date.now() - started };
  } finally {
    clearTimeout(timeout);
    if (socket) void socket.close().catch(() => {});
  }
}

export class MeasurementUnavailable extends Error {}

export async function measurePublicPing(target: string, token: string): Promise<ProbeResult> {
  const hostname = publicHostname(target);
  const endpoint = "https://api.globalping.io/v1/measurements";
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const request = async (url: string, init?: RequestInit) => {
    try {
      const response = await fetch(url, { ...init, headers, redirect: "error", signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new MeasurementUnavailable(`Globalping could not run the measurement (HTTP ${response.status})`);
      return await response.json();
    } catch (error) {
      if (error instanceof MeasurementUnavailable) throw error;
      throw new MeasurementUnavailable("Globalping did not return a usable response");
    }
  };
  const created = pingCreated.safeParse(await request(endpoint, { method: "POST", body: JSON.stringify({ type: "ping", target: hostname, limit: 1 }) }));
  if (!created.success) throw new MeasurementUnavailable("Globalping did not return a measurement ID");
  for (let poll = 0; poll < 4; poll++) {
    await new Promise(resolve => setTimeout(resolve, 1500));
    const parsed = pingMeasurement.safeParse(await request(`${endpoint}/${created.data.id}`));
    if (!parsed.success) break;
    if (parsed.data.status !== "finished") continue;
    const result = parsed.data.results?.[0]?.result;
    if (result?.status !== "finished" || !result.stats || result.stats.rcv > result.stats.total) break;
    const { total, rcv, avg } = result.stats;
    return { status: rcv > 0, code: rcv > 0 ? 200 : 5000, message: `${rcv}/${total} ICMP replies (Globalping)`, responseTime: typeof avg === "number" && avg >= 0 ? avg : 0, peerResponded: rcv > 0 };
  }
  throw new MeasurementUnavailable("Globalping did not complete the ping measurement");
}
