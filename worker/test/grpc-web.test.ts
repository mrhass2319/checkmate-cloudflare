import { afterEach, expect, it, vi } from "vitest";
import { checkGrpcWeb } from "../src/grpc-web";

afterEach(() => vi.unstubAllGlobals());

function response(health: number, status: number) {
  const trailers = new TextEncoder().encode(`grpc-status: ${status}\r\n`);
  const content = new Uint8Array(12 + trailers.length);
  content.set([0, 0, 0, 0, 2, 8, health, 128, 0, 0, 0, trailers.length]);
  content.set(trailers, 12);
  return new Response(content, { headers: { "Content-Type": "application/grpc-web+proto" } });
}

it("requires both SERVING and a successful gRPC status, not just HTTP 200", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(response(1, 0)).mockResolvedValueOnce(response(2, 0)).mockResolvedValueOnce(response(1, 14));
  vi.stubGlobal("fetch", fetch);
  const check = () => checkGrpcWeb("https://example.net/gateway", 443, "test");
  await expect(check()).resolves.toMatchObject({ status: true });
  expect(fetch.mock.calls[0]?.[0]).toBe("https://example.net/gateway/grpc.health.v1.Health/Check");
  expect([...fetch.mock.calls[0]?.[1].body]).toEqual([0, 0, 0, 0, 6, 10, 4, 116, 101, 115, 116]);
  await expect(check()).resolves.toMatchObject({ status: false, peerResponded: true });
  await expect(check()).resolves.toMatchObject({ status: false, peerResponded: true });
});
