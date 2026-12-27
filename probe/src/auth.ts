import { createHmac, timingSafeEqual } from "node:crypto";

export class AuthError extends Error {
  constructor(message: string, public status = 401) { super(message); }
}

export class ReplayGuard {
  private nonces = new Map<string, number>();
  private lastCleanup = 0;
  constructor(private maxEntries = 50_000) {}
  use(nonce: string, now: number) {
    if (now - this.lastCleanup > 60_000 || this.nonces.size > 1000) {
      for (const [key, expiry] of this.nonces) if (expiry <= now) this.nonces.delete(key);
      this.lastCleanup = now;
    }
    if (this.nonces.has(nonce)) throw new AuthError("Request has already been used", 409);
    if (this.nonces.size >= this.maxEntries) throw new AuthError("Replay cache capacity reached", 429);
    this.nonces.set(nonce, now + 5 * 60_000);
  }
}

const header = (headers: Record<string, string | string[] | undefined>, name: string) => {
  const value = headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
};

export function verifySignedRequest(rawBody: Buffer, headers: Record<string, string | string[] | undefined>, secret: string, replay: ReplayGuard, now = Date.now()) {
  const timestamp = header(headers, "X-Checkmate-Timestamp");
  const nonce = header(headers, "X-Checkmate-Nonce");
  const signature = header(headers, "X-Checkmate-Signature");
  if (!timestamp || !/^\d{10,16}$/.test(timestamp) || Math.abs(now - Number(timestamp)) > 5 * 60_000) throw new AuthError("Request timestamp is invalid or expired");
  if (!nonce || !/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) throw new AuthError("Request nonce is invalid");
  if (!signature || !/^[A-Za-z0-9_-]{43}$/.test(signature)) throw new AuthError("Request signature is invalid");
  const expected = createHmac("sha256", secret).update(`${timestamp}.${nonce}.`).update(rawBody).digest();
  const provided = Buffer.from(signature, "base64url");
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) throw new AuthError("Request signature is invalid");
  replay.use(nonce, now);
}
