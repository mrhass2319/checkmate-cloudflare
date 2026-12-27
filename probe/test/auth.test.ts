import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AuthError, ReplayGuard, verifySignedRequest } from "../src/auth.js";

const secret = "test-only-probe-secret-that-is-at-least-32-characters";
const body = Buffer.from('{"ok":true}');
function headers(timestamp = Date.now(), nonce = "nonce-1234567890") {
  const signature = createHmac("sha256", secret).update(`${timestamp}.${nonce}.`).update(body).digest("base64url");
  return { "x-checkmate-timestamp": String(timestamp), "x-checkmate-nonce": nonce, "x-checkmate-signature": signature };
}

describe("probe authentication", () => {
  it("accepts a correctly signed request", () => {
    expect(() => verifySignedRequest(body, headers(), secret, new ReplayGuard())).not.toThrow();
  });
  it("rejects modified bodies and stale timestamps", () => {
    expect(() => verifySignedRequest(Buffer.from("tampered"), headers(), secret, new ReplayGuard())).toThrow(AuthError);
    expect(() => verifySignedRequest(body, headers(Date.now() - 300_001), secret, new ReplayGuard())).toThrow(/timestamp/);
  });
  it("rejects nonce replay", () => {
    const replay = new ReplayGuard(), signed = headers();
    verifySignedRequest(body, signed, secret, replay);
    expect(() => verifySignedRequest(body, signed, secret, replay)).toThrow(/already been used/);
  });
});
