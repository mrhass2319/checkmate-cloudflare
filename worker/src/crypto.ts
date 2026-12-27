const encoder = new TextEncoder();
const decoder = new TextDecoder();
export const b64 = (bytes: ArrayBuffer | Uint8Array) => {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (let i = 0; i < view.length; i += 0x8000) binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(binary);
};
export const fromB64 = (value: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(value), c => c.charCodeAt(0));
const bufferSource = (value: Uint8Array): ArrayBuffer => value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
export const b64url = (bytes: ArrayBuffer | Uint8Array) => b64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
export const fromB64url = (value: string) => fromB64(value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - value.length % 4) % 4));
export const sha256 = async (value: string | Uint8Array) => b64url(await crypto.subtle.digest("SHA-256", typeof value === "string" ? encoder.encode(value) : value as any));
const importHmac = (secret: string, usages: KeyUsage[] = ["sign", "verify"]) => crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, usages);
export const hmac = async (secret: string, value: string | Uint8Array) => {
  const key = await importHmac(secret, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, typeof value === "string" ? encoder.encode(value) : value as any));
};
export const randomToken = (bytes = 32) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));

// Cloudflare Workers WebCrypto currently rejects PBKDF2 counts above 100,000.
export const PASSWORD_PBKDF2_ITERATIONS = 100_000;

export async function hashPassword(password: string): Promise<string> {
  if (password.length < 8 || password.length > 256) throw new Error("Password must contain between 8 and 256 characters");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: PASSWORD_PBKDF2_ITERATIONS }, key, 256);
  return `pbkdf2-sha256$${PASSWORD_PBKDF2_ITERATIONS}$${b64(salt)}$${b64(bits)}`;
}
export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  try {
    const [algorithm, iterationsText, saltText, hashText] = encoded.split("$");
    if (algorithm !== "pbkdf2-sha256" || !iterationsText || !saltText || !hashText) return false;
    const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: fromB64(saltText), iterations: Number(iterationsText) }, key, 256);
    const expected = fromB64(hashText), actual = new Uint8Array(bits);
    if (expected.length !== actual.length) return false;
    let diff = 0;
    for (let i = 0; i < actual.length; i++) diff |= actual[i]! ^ expected[i]!;
    return diff === 0;
  } catch { return false; }
}

const encryptionKey = async (secret: string) => {
  let raw: Uint8Array;
  try { raw = fromB64(secret); } catch { raw = encoder.encode(secret); }
  if (raw.length !== 32) raw = new Uint8Array(await crypto.subtle.digest("SHA-256", bufferSource(raw)));
  return crypto.subtle.importKey("raw", bufferSource(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
};
export async function encrypt(secret: string | undefined, plaintext: string): Promise<string> {
  if (!secret) throw new Error("ENCRYPTION_KEY is required to store credentials");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await encryptionKey(secret);
  return `v1.${b64url(iv)}.${b64url(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode("checkmate-credential-v1") }, key, encoder.encode(plaintext)))}`;
}
export async function decrypt(secret: string | undefined, ciphertext: string): Promise<string> {
  if (!secret) throw new Error("ENCRYPTION_KEY is not configured");
  const [version, ivText, payload] = ciphertext.split(".");
  if (version !== "v1" || !ivText || !payload) throw new Error("Invalid encrypted credential");
  const key = await encryptionKey(secret);
  return decoder.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64url(ivText), additionalData: encoder.encode("checkmate-credential-v1") }, key, fromB64url(payload)));
}

export async function signJwt(payload: Record<string, unknown>, secret: string): Promise<string> {
  const header = b64url(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64url(encoder.encode(JSON.stringify(payload)));
  return `${header}.${body}.${await hmac(secret, `${header}.${body}`)}`;
}
export async function verifyJwt(token: string, secret: string): Promise<Record<string, any> | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts;
  if (!header || !body || !signature) return null;
  try {
    const headerBytes = fromB64url(header), bodyBytes = fromB64url(body), signatureBytes = fromB64url(signature);
    if (b64url(headerBytes) !== header || b64url(bodyBytes) !== body || b64url(signatureBytes) !== signature) return null;
    const parsedHeader = JSON.parse(decoder.decode(headerBytes));
    if (parsedHeader.alg !== "HS256" || parsedHeader.typ !== "JWT") return null;
    const key = await importHmac(secret, ["verify"]);
    const valid = await crypto.subtle.verify("HMAC", key, signatureBytes, encoder.encode(`${header}.${body}`));
    if (!valid) return null;
    const payload = JSON.parse(decoder.decode(bodyBytes));
    if (!Number.isFinite(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch { return null; }
}
