import { z } from "zod";
import { callProbe, probeNodeAvailable, resolveProbeNode } from "./probe-nodes";
import { decrypt, encrypt } from "./crypto";
import type { Store } from "./db";
import { isMicrosoftSmtp, refreshMicrosoftSmtpToken, type MicrosoftSmtpBindings } from "./microsoft-smtp-oauth";
import { sendSmtp } from "./smtp";
import { HttpError } from "./utils";

const controls = /[\x00-\x1f\x7f]/;
const cleanString = (max: number) => z.string().max(max).refine(value => !controls.test(value));
const textField = (max: number) => cleanString(max).nullable();
const emailFields = z.object({
  systemEmailTransport: z.enum(["smtp", "resend", "probe"]),
  systemEmailAuth: z.enum(["password", "xoauth2", "microsoft-oauth2"]),
  systemEmailHost: textField(253),
  systemEmailPort: z.union([z.number(), z.string().regex(/^\d{1,5}$/)]).transform(Number).pipe(z.number().int().min(1).max(65535)).nullable(),
  systemEmailAddress: textField(254),
  systemEmailDisplayName: textField(100),
  systemEmailUser: textField(500),
  systemEmailConnectionHost: textField(253),
  systemEmailTLSServername: textField(253),
  systemEmailSecure: z.boolean(),
  systemEmailPool: z.boolean(),
  systemEmailIgnoreTLS: z.boolean(),
  systemEmailRequireTLS: z.boolean(),
  systemEmailRejectUnauthorized: z.boolean(),
  systemEmailPassword: textField(4096),
}).partial();
type Settings = z.output<typeof emailFields>;
const transportFor = (settings: Settings) => settings.systemEmailTransport ?? (settings.systemEmailHost ? "probe" : "smtp");
const mailbox = z.email().max(254).regex(/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+$/);
const dnsHostname = /^(?=.{1,253}$)(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])?$/i;

function parseSettings(input: unknown) {
  const parsed = emailFields.safeParse(input);
  if (!parsed.success) throw new HttpError(400, `Invalid email setting: ${String(parsed.error.issues[0]?.path[0] ?? "email")}`);
  return parsed.data;
}

function parseAddress(address: unknown, type: "sender" | "recipient") {
  const result = mailbox.safeParse(address);
  if (!result.success) throw new HttpError(400, `Valid email ${type} address is required`);
  return result.data;
}

function validated(settings: Settings, required: boolean) {
  const mode = transportFor(settings), host = settings.systemEmailHost?.toLowerCase() ?? "";
  const port = settings.systemEmailPort ?? (settings.systemEmailSecure ? 465 : 587);
  const microsoftRefresh = mode === "smtp" && settings.systemEmailAuth === "microsoft-oauth2";
  const oauth = settings.systemEmailAuth === "xoauth2" || microsoftRefresh;
  if (mode === "smtp") {
    if (port === 25) throw new HttpError(400, "SMTP port 25 is not supported on Cloudflare Workers");
    if (host && (!dnsHostname.test(host) || /\.(?:localhost|local|internal|test|invalid)$/i.test(host))) {
      throw new HttpError(400, "Worker SMTP requires a public DNS hostname");
    }
    if (isMicrosoftSmtp(host) && (!oauth || settings.systemEmailSecure || port !== 587)) {
      throw new HttpError(400, "Outlook SMTP requires XOAUTH2 and STARTTLS on port 587");
    }
    if (microsoftRefresh && !isMicrosoftSmtp(host)) {
      throw new HttpError(400, "Microsoft token refresh is only supported for the official Outlook SMTP hosts");
    }
    if (required && !host) throw new HttpError(400, "SMTP hostname is required");
  }
  if (mode === "probe" && required && !host) throw new HttpError(400, "SMTP hostname is required");
  if (mode === "probe" && settings.systemEmailAuth && settings.systemEmailAuth !== "password") {
    throw new HttpError(400, "XOAUTH2 is supported only with direct Worker SMTP");
  }
  if (required || settings.systemEmailAddress) parseAddress(settings.systemEmailAddress, "sender");
  return { mode, host, port, oauth, microsoftRefresh };
}

// Do not send a saved credential to a different transport, relay or SMTP account.
function emailCredentialScope(settings: Settings) {
  const mode = transportFor(settings);
  if (mode === "resend") return mode;
  return JSON.stringify([mode, settings.systemEmailHost?.toLowerCase(), Number(settings.systemEmailPort || (settings.systemEmailSecure ? 465 : 587)),
    settings.systemEmailSecure ?? false, settings.systemEmailAuth ?? "password", settings.systemEmailUser || settings.systemEmailAddress,
    ...(mode === "probe" ? [settings.systemEmailIgnoreTLS || false, settings.systemEmailRequireTLS || false,
      settings.systemEmailRejectUnauthorized !== false, settings.systemEmailTLSServername || ""] : [])]);
}

export async function emailSettingsUpdates(current: Record<string, unknown>, input: unknown, key: string | undefined): Promise<Settings> {
  const { systemEmailPassword: credential, ...updates } = parseSettings(input);
  if (!Object.keys(updates).length && credential === undefined) return {};
  const saved = parseSettings({ ...current, systemEmailPassword: undefined });
  const { microsoftRefresh } = validated({ ...saved, ...updates }, false);
  if (microsoftRefresh && credential) throw new HttpError(400, "Set Microsoft token refresh credentials in Worker bindings, not email settings");
  return {
    ...updates,
    ...(credential ? { systemEmailPassword: await encrypt(key, credential) } :
      emailCredentialScope(saved) !== emailCredentialScope({ ...saved, ...updates }) ? { systemEmailPassword: null } : {}),
  };
}

export type EmailExtras = { text?: string; headers?: Record<string, string> };
const allowedHeaders = new Set(["List-Unsubscribe", "List-Unsubscribe-Post"]);

function checkedExtras(extras: EmailExtras | undefined): EmailExtras {
  const headers = Object.entries(extras?.headers ?? {});
  if (headers.some(([name, value]) => !allowedHeaders.has(name) || controls.test(value) || value.length > 900) ||
    (extras?.text !== undefined && (extras.text.length > 64 * 1024 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(extras.text)))) {
    throw new HttpError(400, "Invalid email message");
  }
  return { ...(extras?.text !== undefined ? { text: extras.text } : {}), ...(headers.length ? { headers: Object.fromEntries(headers) } : {}) };
}

export async function emailConfigured(store: Store): Promise<boolean> {
  try {
    const { systemEmailPassword, ...document } = await store.settings(true);
    const settings = parseSettings(document), { mode, microsoftRefresh } = validated(settings, true);
    if (mode === "probe") return probeNodeAvailable(store);
    return Boolean(systemEmailPassword) || microsoftRefresh;
  } catch { return false; }
}

async function sendResend(credential: string, from: string, to: string, subject: string, html: string, extras: EmailExtras = {}): Promise<{ messageId?: string }> {
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${credential}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject, html, ...extras }),
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    void response.body?.cancel().catch(() => {});
    if (response.ok) return {};
  } catch { /* Do not expose provider response text or credentials. */ }
  throw new HttpError(502, "Resend email delivery failed");
}

export async function sendSystemEmail(store: Store, to: string, subject: string, html: string, overrides?: unknown, extras?: EmailExtras) {
  const content = checkedExtras(extras);
  const { systemEmailPassword: savedCredential, ...document } = await store.settings(true);
  const current = parseSettings(document);
  const { systemEmailPassword: supplied, ...changes } = overrides === undefined ? {} : parseSettings(overrides);
  const settings = { ...current, ...changes };
  const { mode, host, port, oauth, microsoftRefresh } = validated(settings, true);
  const from = parseAddress(settings.systemEmailAddress, "sender"), recipient = parseAddress(to, "recipient");
  const name = settings.systemEmailDisplayName?.trim() ?? "";
  if (controls.test(name) || name.length > 100 || !subject || controls.test(subject) || subject.length > 400 ||
    html.length > 128 * 1024 || new TextEncoder().encode(html).length > 128 * 1024) {
    throw new HttpError(400, "Invalid email message");
  }
  let credential = supplied || "";
  if (microsoftRefresh && supplied) throw new HttpError(400, "Set Microsoft token refresh credentials in Worker bindings, not email settings");
  if (!microsoftRefresh && !credential && typeof savedCredential === "string" && emailCredentialScope(current) === emailCredentialScope(settings)) {
    try {
      credential = savedCredential.startsWith("v1.")
        ? await decrypt(store.env.ENCRYPTION_KEY, savedCredential)
        : savedCredential;
    } catch { throw new Error("Stored email credential could not be decrypted"); }
  }
  if (controls.test(credential) || credential.length > 4096) throw new HttpError(400, "Invalid email credential");
  if (mode === "resend") {
    if (!credential) throw new HttpError(400, "Resend API key is required");
    const sender = name ? `"${name.replace(/["\\]/g, "\\$&")}" <${from}>` : from;
    return sendResend(credential, sender, recipient, subject, html, content);
  }
  if (mode === "smtp") {
    const user = settings.systemEmailUser || from;
    if (controls.test(user) || user.length > 500) throw new HttpError(400, "Invalid SMTP username");
    if (microsoftRefresh) credential = await refreshMicrosoftSmtpToken(host, store.env as MicrosoftSmtpBindings);
    if (!credential) throw new HttpError(400, oauth ? "SMTP OAuth2 access token is required" : "SMTP password is required");
    return sendSmtp({ hostname: host, port, implicitTls: Boolean(settings.systemEmailSecure), oauth, user, credential }, {
      from, to: recipient, name, subject, html, ...content,
    });
  }
  if (!(await probeNodeAvailable(store))) throw new HttpError(400, "Probe SMTP requires a configured private monitoring node");
  try {
    const { systemEmailTransport: _, systemEmailAuth: __, ...config } = parseSettings({ ...settings, systemEmailPassword: undefined });
    const result = await callProbe(await resolveProbeNode(store, undefined, "probe SMTP"), "email", {
      to: recipient, subject, html, ...content,
      config: { ...Object.fromEntries(Object.entries(config).filter(([, value]) => value != null)),
        systemEmailPort: port, systemEmailPassword: credential || undefined },
    }, 30_000);
    return { messageId: typeof result?.messageId === "string" && result.messageId.length <= 512 && !controls.test(result.messageId) ? result.messageId : undefined };
  } catch { throw new HttpError(502, "Probe SMTP delivery failed"); }
}
