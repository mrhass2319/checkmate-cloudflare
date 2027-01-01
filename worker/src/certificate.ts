import { publicHttpsEndpoint } from "./public-lookup-http";

export async function inspectPublicCertificate(binding: Fetcher, cacheOrigin: string, target: string): Promise<string | null> {
  const origin = publicHttpsEndpoint(target).origin;
  const request = new Request(`${origin}/`);
  const key = new Request(new URL(`/__checkmate_certificate_cache?origin=${encodeURIComponent(origin)}`, cacheOrigin));
  const cache = await caches.open("checkmate-certificate");
  const cached = await cache.match(key);
  if (cached) return cached.text();

  const { default: puppeteer } = await import("@cloudflare/puppeteer");
  const browser = await puppeteer.launch(binding);
  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on("request", intercepted => {
      if (intercepted.isNavigationRequest() && intercepted.url() === request.url && !intercepted.redirectChain().length) {
        return intercepted.continue();
      }
      return intercepted.abort();
    });
    let validTo: number | undefined;
    page.on("response", response => {
      if (response.url() === request.url && response.request().isNavigationRequest()) validTo = response.securityDetails()?.validTo();
    });
    try { await page.goto(request.url, { waitUntil: "domcontentloaded", timeout: 8000 }); }
    catch (error) { if (!validTo) throw error; }
    if (typeof validTo !== "number" || !Number.isFinite(validTo) || validTo <= 0) return null;
    const certificateDate = new Date(validTo * 1000).toISOString();
    await cache.put(key, new Response(certificateDate, { headers: { "Cache-Control": "public, max-age=3600" } }));
    return certificateDate;
  } finally {
    await browser.close();
  }
}
