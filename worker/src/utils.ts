import type { AppContext } from "./env";

export const nowIso = () => new Date().toISOString();
export const id = () => crypto.randomUUID().replaceAll("-", "").slice(0, 24);
export const clampInt = (value: unknown, fallback: number, min: number, max: number) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : fallback;
};
export const asArray = <T>(value: T | T[] | undefined | null): T[] => value == null ? [] : Array.isArray(value) ? value : [value];
export const parseJson = <T>(value: unknown, fallback: T): T => {
  if (typeof value !== "string") return (value as T) ?? fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
};
export const stripSecretFields = <T extends Record<string, any>>(value: T): T => {
  const copy = { ...value };
  delete copy.password;
  delete copy.passwordHash;
  delete copy.password_hash;
  delete copy.profileImage;
  delete copy.dockerTlsKey;
  delete copy.systemEmailPassword;
  delete copy.pagespeedApiKey;
  delete copy.jwtSecret;
  delete copy.telemetryInstanceId;
  return copy;
};
export const ok = <T>(c: AppContext, msg: string, data?: T, status = 200) => c.json({ success: true, msg, ...(data === undefined ? {} : { data }) }, status as any);
export const fail = (c: AppContext, msg: string, status = 400, data?: unknown) => c.json({ success: false, msg, ...(data === undefined ? {} : { data }) }, status as any);
export const requireId = (value: string | undefined, name = "id") => {
  if (!value || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new HttpError(400, `Invalid ${name}`);
  return value;
};
export const param = (c: AppContext, name: string) => c.req.param(name)!;
export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) { super(message); }
}
const readBounded = async (request: Request, maxBytes: number): Promise<Uint8Array> => {
  const length = Number(request.headers.get("content-length") || 0);
  if (!Number.isFinite(length) || length < 0 || length > maxBytes) throw new HttpError(413, "Request body too large");
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { await reader.cancel(); throw new HttpError(413, "Request body too large"); }
    chunks.push(value);
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
};
export const body = async <T = Record<string, any>>(c: AppContext, maxBytes = 1_048_576): Promise<T> => {
  const bytes = await readBounded(c.req.raw, maxBytes);
  const contentType = c.req.header("content-type") || "";
  if (/^multipart\/form-data\s*;/i.test(contentType) || /^application\/x-www-form-urlencoded\s*(?:;|$)/i.test(contentType)) {
    let form: FormData;
    try { form = await new Response(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, { headers: { "Content-Type": contentType } }).formData(); }
    catch { throw new HttpError(400, "Invalid form request body"); }
    const value: Record<string, any> = {};
    for (const [key, entry] of form.entries()) {
      if (key.endsWith("[]")) {
        const field = key.slice(0, -2);
        (value[field] ||= []).push(entry);
      } else if (key in value) value[key] = [...(Array.isArray(value[key]) ? value[key] : [value[key]]), entry];
      else value[key] = entry;
    }
    return value as T;
  }
  try { return (bytes.byteLength ? JSON.parse(new TextDecoder().decode(bytes)) : {}) as T; }
  catch { throw new HttpError(400, "Invalid JSON request body"); }
};
export const safeEqual = (a: string, b: string) => {
  const aa = new TextEncoder().encode(a), bb = new TextEncoder().encode(b);
  if (aa.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < aa.length; i++) diff |= aa[i]! ^ bb[i]!;
  return diff === 0;
};
export const DATE_RANGES = ["recent", "hour", "day", "week", "month", "3months", "year"] as const;
export const rangeStart = (range: string | undefined, now = Date.now()) => {
  const durations: Record<string, number> = {
    recent: 2 * 60 * 60 * 1000,
    hour: 60 * 60 * 1000,
    day: 24 * 60 * 60 * 1000,
    week: 7 * 24 * 60 * 60 * 1000,
    month: 30 * 24 * 60 * 60 * 1000,
    "3months": 90 * 24 * 60 * 60 * 1000,
    year: 365 * 24 * 60 * 60 * 1000,
  };
  return now - (durations[range || "recent"] || durations.recent!);
};
export const bucketMs = (range: string | undefined) => range === "hour" || range === "recent" ? 5 * 60_000 : range === "day" ? 60 * 60_000 : 24 * 60 * 60_000;
export const numberParam = (value: string | undefined, fallback: number, min = 0, max = 1000) => clampInt(value, fallback, min, max);
export const validateTargetUrl = (raw: string) => {
  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new HttpError(400, "Only credential-free HTTP(S) targets are supported");
  if (url.hostname === "localhost" || url.hostname.endsWith(".localhost")) throw new HttpError(400, "Local Worker targets are not allowed");
  return url;
};
export const redact = (value: unknown): unknown => JSON.stringify(value, (key, current) => /password|secret|token|authorization|private.?key/i.test(key) ? "[REDACTED]" : current);
