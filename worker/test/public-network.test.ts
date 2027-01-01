import { afterEach, describe, expect, it, vi } from "vitest";
import { checkPublicPort, measurePublicPing, MeasurementUnavailable, publicHostname } from "../src/public-network";

const connect = vi.hoisted(() => vi.fn());
vi.mock("cloudflare:sockets", () => ({ connect }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  connect.mockReset();
});

it("uses a bounded TCP connect and releases the socket without writing data", async () => {
  const close = vi.fn().mockResolvedValue(undefined);
  connect.mockReturnValue({ opened: Promise.resolve(), closed: Promise.resolve(), close });
  await expect(checkPublicPort("example.net", 443)).resolves.toMatchObject({ status: true });
  expect(connect).toHaveBeenCalledWith({ hostname: "example.net", port: 443 });
  expect(close).toHaveBeenCalledOnce();
  await expect(checkPublicPort("example.net", 25)).rejects.toThrow("other than 25");
  expect(connect).toHaveBeenCalledOnce();
});

describe("public checks", () => {
  it("accepts public TCP targets but rejects local and credential-bearing addresses", () => {
    expect(publicHostname("example.com")).toBe("example.com");
    expect(publicHostname("2606:4700:4700::1111")).toBe("2606:4700:4700::1111");
    for (const target of ["127.1", "10.0.0.1", "::ffff:127.0.0.1", "device.local", "https://example.com/path"]) {
      expect(() => publicHostname(target)).toThrow();
    }
  });

  it("distinguishes confirmed ICMP loss from provider quota exhaustion", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: "measurement" }))
      .mockResolvedValueOnce(Response.json({ status: "finished", results: [{ result: { status: "finished", stats: { total: 3, rcv: 0 } } }] }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }));
    vi.stubGlobal("fetch", fetch);
    const check = measurePublicPing("example.net", "test-token");
    await vi.advanceTimersByTimeAsync(1500);
    await expect(check).resolves.toMatchObject({ status: false, peerResponded: false });
    await expect(measurePublicPing("example.net", "test-token")).rejects.toBeInstanceOf(MeasurementUnavailable);
  });
});
