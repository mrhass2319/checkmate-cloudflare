import sslChecker from "ssl-checker";
import * as whoiser from "whoiser";
import { parse as parseDomain } from "tldts";
import nodemailer from "nodemailer";

const EXPIRY_KEY = /(expiry date|expiration|paid-?till|registration expiration)/i;
const cache = new Map<string, { domain: string | null; expiryDate: string | null; expiresAt: number }>();
const firstString = (value: unknown) => {
  const candidate = Array.isArray(value) ? value[0] : value;
  return typeof candidate === "string" && candidate ? candidate : undefined;
};
function parseExpiry(raw: string): string | null {
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const fromParts = (year?: string, month?: string, day?: string) => {
    const index = months.indexOf((month || "").toLowerCase());
    if (index < 0) return null;
    const date = new Date(Date.UTC(Number(year), index, Number(day)));
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  };
  const dayFirst = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(raw.trim());
  if (dayFirst) return fromParts(dayFirst[3], dayFirst[2], dayFirst[1]);
  const yearFirst = /^(\d{4})-([A-Za-z]{3})-(\d{1,2})\.?$/.exec(raw.trim());
  if (yearFirst) return fromParts(yearFirst[1], yearFirst[2], yearFirst[3]);
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}
export function extractExpiry(data: object): string | null {
  const key = Object.keys(data).find(value => EXPIRY_KEY.test(value));
  if (!key) return null;
  const raw = firstString((data as Record<string, unknown>)[key]);
  return raw ? parseExpiry(raw) : null;
}
export async function certificate(monitor: { url: string }) {
  const url = new URL(monitor.url);
  if (url.protocol !== "https:") return null;
  try {
    const result = await sslChecker(url.hostname, { port: url.port ? Number(url.port) : 443, timeout: 10_000 });
    return result.validTo ? result : null;
  } catch { return null; }
}
export async function domainExpiry(monitor: { url: string }) {
  const domain = parseDomain(new URL(monitor.url).hostname).domain;
  if (!domain) return { domain: null, expiryDate: null };
  const cached = cache.get(domain);
  if (cached && cached.expiresAt > Date.now()) return { domain: cached.domain, expiryDate: cached.expiryDate };
  const override = domain.endsWith(".tr") ? "whois.trabis.gov.tr" : undefined;
  const result = await whoiser.domain(domain, { timeout: 10_000, ...(override ? { host: override } : {}) });
  const first = Object.values(result)[0];
  const expiryDate = extractExpiry(typeof first === "object" && first !== null && !Array.isArray(first) ? first : {});
  const output = { domain, expiryDate };
  cache.set(domain, { ...output, expiresAt: Date.now() + (expiryDate ? 3_600_000 : 600_000) });
  if (cache.size > 1000) for (const [key, value] of cache) { if (value.expiresAt <= Date.now()) cache.delete(key); if (cache.size <= 1000) break; }
  return output;
}
export async function sendEmail(input: any) {
  const config = input.config;
  const options: import("nodemailer/lib/smtp-transport").SMTPTransportOptions = {
    host: config.systemEmailHost,
    port: Number(config.systemEmailPort || 587),
    secure: Boolean(config.systemEmailSecure),
    auth: { user: config.systemEmailUser || config.systemEmailAddress, pass: config.systemEmailPassword },
    name: config.systemEmailConnectionHost || "localhost",
    connectionTimeout: 5000,
    pool: Boolean(config.systemEmailPool),
    ignoreTLS: Boolean(config.systemEmailIgnoreTLS),
    requireTLS: Boolean(config.systemEmailRequireTLS),
    tls: {
      rejectUnauthorized: config.systemEmailRejectUnauthorized !== false,
      servername: config.systemEmailTLSServername || undefined,
    },
  };
  const transporter = nodemailer.createTransport(options);
  try {
    await transporter.verify();
    const from = config.systemEmailDisplayName?.trim() ? { name: config.systemEmailDisplayName.trim(), address: config.systemEmailAddress } : config.systemEmailAddress;
    const result = await transporter.sendMail({ to: input.to, from, subject: input.subject, html: input.html, ...(input.text ? { text: input.text } : {}), ...(input.headers ? { headers: input.headers } : {}) });
    return { messageId: result.messageId };
  } finally { transporter.close(); }
}
