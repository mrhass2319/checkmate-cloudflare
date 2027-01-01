import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const IANA = "https://data.iana.org/rdap/dns.json";
const registry = "https://rdap.example.net/base/";
const bootstrap = () => Response.json({
  services: [[["uk", "de", "com"], ["http://rdap.example.com/", "https://127.0.0.1/", "https://user@rdap.example.com/", registry]]],
});
const rdap = (data: unknown, status = 200) => Response.json(data, { status, headers: { "content-type": "application/rdap+json" } });

beforeEach(() => vi.resetModules());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("IANA bootstrap RDAP lookup", () => {
  it("queries the registrable ICANN domain, normalizes IDNs, and uses only the domain resource", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(bootstrap())
      .mockResolvedValueOnce(rdap({
        objectClassName: "domain", ldhName: "EXAMPLE.CO.UK",
        links: [{ rel: "related", href: "https://127.0.0.1/sensitive" }],
        events: [
          { eventAction: "registration", eventDate: "2020-03-01T01:00:00Z" },
          { eventAction: "expiration", eventDate: "2030-03-01T01:00:00+01:00" },
        ],
      }))
      .mockResolvedValueOnce(rdap({ objectClassName: "domain", unicodeName: "bücher.de" }))
      .mockResolvedValueOnce(rdap({ objectClassName: "domain", ldhName: "blogspot.com" }));
    vi.stubGlobal("fetch", fetch);
    const { lookupDomainExpiry } = await import("../src/rdap");
    await expect(lookupDomainExpiry("https://www.api.example.CO.UK./private")).resolves.toEqual({
      domain: "example.co.uk", expiryDate: "2030-03-01T00:00:00.000Z",
    });
    await expect(lookupDomainExpiry("shop.bücher.de")).resolves.toEqual({ domain: "xn--bcher-kva.de", expiryDate: null });
    await expect(lookupDomainExpiry("tenant.blogspot.com")).resolves.toEqual({ domain: "blogspot.com", expiryDate: null });
    await expect(lookupDomainExpiry("https://127.0.0.1")).resolves.toEqual({ domain: null, expiryDate: null });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      IANA, `${registry}domain/example.co.uk`, `${registry}domain/xn--bcher-kva.de`, `${registry}domain/blogspot.com`,
    ]);
    expect(fetch.mock.calls.every(([, options]) => options.redirect === "manual")).toBe(true);
  });

  it("reuses a valid no-expiry result only for the negative TTL", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fetch = vi.fn().mockResolvedValueOnce(bootstrap())
      .mockResolvedValueOnce(rdap({ objectClassName: "domain", events: [] }))
      .mockResolvedValueOnce(rdap({ errorCode: 404 }, 404));
    vi.stubGlobal("fetch", fetch);
    const { lookupDomainExpiry } = await import("../src/rdap");
    await expect(lookupDomainExpiry("a.example.com")).resolves.toEqual({ domain: "example.com", expiryDate: null });
    vi.setSystemTime(Date.now() + 599_999);
    await expect(lookupDomainExpiry("b.example.com")).resolves.toEqual({ domain: "example.com", expiryDate: null });
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + 1);
    await expect(lookupDomainExpiry("example.com")).resolves.toEqual({ domain: "example.com", expiryDate: null });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("rejects and does not cache redirects, transport errors or malformed expiry data", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(bootstrap())
      .mockResolvedValueOnce(Response.redirect("https://127.0.0.1/rdap"))
      .mockRejectedValueOnce(new Error("provider unreachable"))
      .mockResolvedValueOnce(rdap({ objectClassName: "domain", events: [{ eventAction: "expiration", eventDate: "2035-02-29T03:04:05Z" }] }))
      .mockResolvedValueOnce(rdap({ objectClassName: "domain", events: [{ eventAction: "expiration", eventDate: "2035-01-02T03:04:05Z" }] }));
    vi.stubGlobal("fetch", fetch);
    const { lookupDomainExpiry, RdapProviderError } = await import("../src/rdap");
    for (let i = 0; i < 3; i++) await expect(lookupDomainExpiry("example.com")).rejects.toBeInstanceOf(RdapProviderError);
    await expect(lookupDomainExpiry("example.com")).resolves.toEqual({ domain: "example.com", expiryDate: "2035-01-02T03:04:05.000Z" });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([IANA, ...Array(4).fill(`${registry}domain/example.com`)]);
  });

  it("rejects oversized bootstrap documents without reading further or caching the error", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({ start: controller => controller.enqueue(new Uint8Array(512 * 1024 + 1)), cancel });
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(body, { headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(bootstrap())
      .mockResolvedValueOnce(rdap({ objectClassName: "domain" }));
    vi.stubGlobal("fetch", fetch);
    const { lookupDomainExpiry, RdapProviderError } = await import("../src/rdap");
    await expect(lookupDomainExpiry("example.com")).rejects.toBeInstanceOf(RdapProviderError);
    expect(cancel).toHaveBeenCalledOnce();
    await expect(lookupDomainExpiry("example.com")).resolves.toEqual({ domain: "example.com", expiryDate: null });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([IANA, IANA, `${registry}domain/example.com`]);
  });
});
