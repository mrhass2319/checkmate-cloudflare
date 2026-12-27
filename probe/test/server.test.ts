import { createHmac } from "node:crypto";
import http, { type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProbeServer } from "../src/index.js";

const secret = "test-only-probe-secret-that-is-at-least-32-characters";
let target: Server, probe: Server, targetUrl: string, probeUrl: string;
const listen = (server: Server) => new Promise<number>(resolve => server.listen(0, "127.0.0.1", () => resolve((server.address() as any).port)));
const close = (server: Server) => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));

beforeEach(async () => {
  target = http.createServer((req, res) => {
    if (req.url === "/redirect") { res.writeHead(302); res.end(); return; }
    if (req.url === "/large") { res.writeHead(200, { "Content-Type": "text/plain" }); res.end(Buffer.alloc(8 * 1024 * 1024 + 1, 65)); return; }
    res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ data: { cpu: { usage_percent: 0.25 } }, ok: true }));
  });
  probe = createProbeServer(secret);
  targetUrl = `http://127.0.0.1:${await listen(target)}`;
  probeUrl = `http://127.0.0.1:${await listen(probe)}`;
});
afterEach(async () => { await Promise.all([close(target), close(probe)]); });

async function call(payload: unknown, signed = true) {
  const body = JSON.stringify(payload), timestamp = String(Date.now()), nonce = crypto.randomUUID();
  const signature = signed ? createHmac("sha256", secret).update(`${timestamp}.${nonce}.${body}`).digest("base64url") : "invalid";
  return fetch(`${probeUrl}/v1/check`, { method: "POST", headers: { "Content-Type": "application/json", "X-Checkmate-Timestamp": timestamp, "X-Checkmate-Nonce": nonce, "X-Checkmate-Signature": signature }, body });
}
const monitor = (url: string, extra: Record<string, unknown> = {}) => ({ id: "monitor", teamId: "team", type: "http", url, method: "GET", customUpCodes: [], ...extra });

describe("signed probe API", () => {
  it("rejects unsigned requests", async () => { expect((await call({ monitor: monitor(`${targetUrl}/`) }, false)).status).toBe(401); });
  it("treats redirects as down unless explicitly accepted", async () => {
    const normal = await (await call({ monitor: monitor(`${targetUrl}/redirect`) })).json();
    expect(normal.status).toBe(false);
    const custom = await (await call({ monitor: monitor(`${targetUrl}/redirect`, { customUpCodes: [302] }) })).json();
    expect(custom.status).toBe(true);
  });
  it("enforces the response inspection limit", async () => {
    const result = await (await call({ monitor: monitor(`${targetUrl}/large`) })).json();
    expect(result.status, JSON.stringify(result)).toBe(false);
    expect(result.message).toContain("8 MiB");
  });
  it("returns bounded hardware payloads", async () => {
    const result = await (await call({ monitor: monitor(`${targetUrl}/`, { type: "hardware" }) })).json();
    expect(result.status).toBe(true);
    expect(result.payload.data.cpu.usage_percent).toBe(0.25);
  });
});
