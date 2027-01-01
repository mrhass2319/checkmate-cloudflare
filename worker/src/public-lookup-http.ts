import { parse } from "tldts";

export function publicHttpsEndpoint(value: string): URL {
  const url = new URL(value);
  const domain = parse(url.hostname, { extractHostname: false });
  if (url.protocol !== "https:" || url.username || url.password || url.hash || !domain.isIcann || !domain.domain) {
    throw new Error("Expected a credential-free HTTPS endpoint on a public DNS name");
  }
  return url;
}

export function discardResponse(response: Response) {
  void response.body?.cancel().catch(() => {});
}

export async function readLookupBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = response.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
    discardResponse(response);
    throw new Error("Provider response is too large");
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new Error("Provider response is too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
