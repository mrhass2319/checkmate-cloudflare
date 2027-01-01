import { describe, expect, it, vi } from "vitest";
import { encrypt } from "../src/crypto";
import type { Store } from "../src/db";
import { callProbe, originError, resolveProbeNode, vpcBindings } from "../src/probe-nodes";

const key = "0123456789abcdef0123456789abcdef", secret = "s".repeat(40);
const storeWith = (nodes: Record<string, unknown>[], env: Record<string, unknown> = {}) => ({
  env: { ENCRYPTION_KEY: key, ...env },
  docs: async () => nodes,
  getDoc: async (_collection: string, id: string) => nodes.find(node => node.id === id) ?? null,
}) as unknown as Store;
const node = async (id: string, extra: Record<string, unknown> = {}) => ({ id, name: id, transport: "https", url: `https://${id}.example.com/`, secret: await encrypt(key, secret), ...extra });

describe("private node resolution", () => {
  it("prefers an explicit node, then the D1 default, then the legacy Worker variables", async () => {
    const legacy = { PROBE_URL: "https://legacy.example.com", PROBE_SECRET: secret };
    const nodes = [await node("lab"), await node("home", { isDefault: true })];
    expect((await resolveProbeNode(storeWith(nodes, legacy), "lab")).id).toBe("lab");
    expect((await resolveProbeNode(storeWith(nodes, legacy))).id).toBe("home");
    expect((await resolveProbeNode(storeWith([await node("lab")], legacy))).id).toBe("env");
    expect((await resolveProbeNode(storeWith(nodes, legacy), "env")).url.hostname).toBe("legacy.example.com");
    await expect(resolveProbeNode(storeWith(nodes), "gone")).rejects.toThrow("no longer exists");
    await expect(resolveProbeNode(storeWith([]))).rejects.toThrow("private monitoring node is required");
  });

  it("routes VPC nodes through their binding with signed requests and rejects missing bindings", async () => {
    const fetcher = { fetch: vi.fn(async () => Response.json({ ok: true })) };
    const vpc = await node("vpc", { transport: "vpc", url: "http://localhost:8080/", vpcBinding: "PROBE_VPC_HOME", isDefault: true });
    const resolved = await resolveProbeNode(storeWith([vpc], { PROBE_VPC_HOME: fetcher, PROBE_VPC_bad: fetcher }));
    expect(resolved.secret).toBe(secret);
    await expect(callProbe(resolved, "games", {})).resolves.toEqual({ ok: true });
    const [url, init] = fetcher.fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/v1/games");
    expect((init.headers as Record<string, string>)["X-Checkmate-Signature"]).toMatch(/\S{20,}/);
    expect(vpcBindings({ PROBE_VPC_HOME: fetcher, PROBE_VPC_bad: fetcher, PROBE_URL: "x" } as any)).toEqual(["PROBE_VPC_HOME"]);
    await expect(resolveProbeNode(storeWith([vpc]))).rejects.toThrow("VPC binding");
  });

  it("only allows plain HTTP for VPC origins or loopback", () => {
    expect(originError("http://probe.internal:8080", "vpc")).toBeNull();
    expect(originError("http://probe.internal:8080", "https")).toMatch(/HTTPS/);
    expect(originError("http://127.0.0.1:8080", "https")).toBeNull();
    expect(originError(Object.assign(new URL("https://probe.example.com"), { username: "user" }).href, "https")).toMatch(/credentials/);
    expect(originError("https://probe.example.com/path", "https")).toMatch(/path/);
  });
});
