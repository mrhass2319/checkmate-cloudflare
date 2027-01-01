import { afterEach, describe, expect, it, vi } from "vitest";
import { checkPublicDns, DEFAULT_DOH_ENDPOINT } from "../src/public-dns";

const wireHeaders = { "content-type": "application/dns-message" };
const query = { url: "https://www.example.com/path" };

function dnsResponse(request: RequestInit, answers: number[][], flags = 0x8180): Response {
  const question = new Uint8Array(request.body as ArrayBuffer);
  const wire = new Uint8Array(question.length + answers.reduce((size, answer) => size + answer.length, 0));
  wire.set(question);
  const header = new DataView(wire.buffer);
  header.setUint16(2, flags);
  header.setUint16(6, answers.length);
  let offset = question.length;
  for (const answer of answers) {
    wire.set(answer, offset);
    offset += answer.length;
  }
  return new Response(wire, { headers: wireHeaders });
}

function record(owner: number[], type: number, data: number[]) {
  return [...owner, 0, type, 0, 1, 0, 0, 0, 30, data.length >> 8, data.length & 255, ...data];
}

afterEach(() => vi.unstubAllGlobals());

describe("public DNS over HTTPS", () => {
  it("uses the default resolver with an RFC 8484 wire request and resolves the matching CNAME chain", async () => {
    const fetch = vi.fn((_url: string, init: RequestInit) => dnsResponse(init, [
      record([0xc0, 12], 5, [3, 99, 100, 110, 0xc0, 16]),
      record([3, 99, 100, 110, 0xc0, 16], 1, [192, 0, 2, 1]),
    ]));
    vi.stubGlobal("fetch", fetch);
    await expect(checkPublicDns(query)).resolves.toMatchObject({
      status: true, code: 200, peerResponded: true,
      payload: { hostname: "www.example.com", recordType: "A", resolved: true, results: ["192.0.2.1"] },
    });
    expect(fetch).toHaveBeenCalledWith(DEFAULT_DOH_ENDPOINT, expect.objectContaining({
      method: "POST", redirect: "manual", headers: { Accept: "application/dns-message", "Content-Type": "application/dns-message" },
    }));
    const outgoing = new Uint8Array(fetch.mock.calls[0]![1].body as ArrayBuffer);
    expect([...outgoing.slice(0, 12)]).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
    expect([...outgoing.slice(-5)]).toEqual([0, 0, 1, 0, 1]);
  });

  it("queries the explicit HTTPS resolver without treating an unrelated answer as success", async () => {
    const endpoint = "https://resolver.example.net:8443/custom?profile=public";
    const fetch = vi.fn((_url: string, init: RequestInit) => dnsResponse(init, [
      record([3, 99, 100, 110, 0xc0, 16], 28, [0x20, 1, 0xd, 0xb8, ...Array(11).fill(0), 1]),
    ]));
    vi.stubGlobal("fetch", fetch);
    await expect(checkPublicDns({ ...query, dnsRecordType: "AAAA" }, endpoint)).resolves.toMatchObject({
      status: false, peerResponded: true, message: "No matching DNS records",
    });
    expect(fetch.mock.calls[0]![0]).toBe(endpoint);
    expect([...new Uint8Array(fetch.mock.calls[0]![1].body as ArrayBuffer).slice(-4)]).toEqual([0, 28, 0, 1]);
  });

  it("keeps an explicit legacy IP or non-HTTPS endpoint out of the default DoH path", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const withUser = new URL("https://example.net/dns");
    withUser.username = "mock-user";
    for (const endpoint of ["1.1.1.1", "http://example.net/dns", "https://127.0.0.1/dns", withUser.href]) {
      await expect(checkPublicDns(query, endpoint)).resolves.toMatchObject({ status: false, peerResponded: false });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("distinguishes NXDOMAIN from transport failure and never follows a redirect", async () => {
    const fetch = vi.fn()
      .mockImplementationOnce((_url: string, init: RequestInit) => dnsResponse(init, [], 0x8183))
      .mockRejectedValueOnce(new Error("network unavailable"))
      .mockResolvedValueOnce(Response.redirect("https://127.0.0.1/dns"));
    vi.stubGlobal("fetch", fetch);
    await expect(checkPublicDns(query)).resolves.toMatchObject({ peerResponded: true, message: "DNS name does not exist" });
    await expect(checkPublicDns(query)).resolves.toMatchObject({ peerResponded: false, message: "Could not reach DoH provider" });
    await expect(checkPublicDns(query)).resolves.toMatchObject({ peerResponded: true, message: "DoH provider returned HTTP 302" });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("cancels a streamed response past the DNS wire limit", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({ start: controller => controller.enqueue(new Uint8Array(65_536)), cancel });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, { headers: wireHeaders })));
    await expect(checkPublicDns(query)).resolves.toMatchObject({ status: false, peerResponded: true, message: "Invalid or incomplete DoH response" });
    expect(cancel).toHaveBeenCalledOnce();
  });
});
