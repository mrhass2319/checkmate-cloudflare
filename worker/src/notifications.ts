import { z } from "zod";
import { jwtMiddleware, roles } from "./auth";
import { Store } from "./db";
import type { Env, AppContext } from "./env";
import type { Check, Document, Monitor } from "./types";
import { decrypt, encrypt, randomToken } from "./crypto";
import { callProbe } from "./check-engine";
import { body, fail, HttpError, ok, param, redact } from "./utils";

const channels = ["email", "slack", "discord", "webhook", "rocket_chat", "pager_duty", "matrix", "teams", "telegram", "pushover", "signalgrid", "twilio", "ntfy"] as const;
const notificationSchema = z.object({
  notificationName: z.string().trim().min(1).max(200),
  type: z.enum(channels),
  address: z.string().max(4096).optional(),
  phone: z.string().max(50).optional(),
  homeserverUrl: z.string().max(2048).optional(),
  roomId: z.string().max(500).optional(),
  accessToken: z.string().max(4096).optional(),
  accountSid: z.string().max(200).optional(),
  twilioPhoneNumber: z.string().max(50).optional(),
  topic: z.string().max(255).optional(),
  ntfyAuthType: z.enum(["none", "token", "basic"]).optional(),
  ntfyUsername: z.string().max(255).optional(),
}).passthrough();
const admin = roles("admin", "superadmin");
const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);

export type AlertMessage = {
  type: string;
  severity: "critical" | "warning" | "info" | "success";
  monitor: { id: string; name: string; url: string; type: string; status: string };
  content: { title: string; summary: string; details: string[]; timestamp: Date };
  clientHost: string;
  metadata: { teamId: string };
};

async function transport(store: Store, overrides: Record<string, any> = {}) {
  const settings = await store.settings(true), config = { ...settings, ...overrides };
  if (config.systemEmailPassword?.startsWith("v1.")) config.systemEmailPassword = await decrypt(store.env.ENCRYPTION_KEY, config.systemEmailPassword);
  for (const key of ["id", "checkTTL", "pagespeedApiKey", "jwtSecret", "telemetryInstanceId", "createdAt", "updatedAt"]) delete config[key];
  return config;
}

export async function sendEmail(store: Store, to: string, subject: string, html: string, overrides: Record<string, any> = {}) {
  const config = await transport(store, overrides);
  if (!config.systemEmailHost || !config.systemEmailAddress) throw new Error("System email is not configured");
  return callProbe(store.env, "email", { to, subject, html, config }, 30_000);
}

export async function sendRecoveryEmail(env: Env["Bindings"], store: Store, user: Record<string, any>, token: string, origin: string) {
  const base = env.CLIENT_HOST || origin, link = `${base.replace(/\/$/, "")}/set-new-password?recoveryToken=${encodeURIComponent(token)}`;
  const html = `<!doctype html><html><body><h2>Reset your Checkmate password</h2><p>Hello ${escapeHtml(user.firstName)},</p><p>This link expires in 15 minutes. If you did not request it, ignore this email.</p><p><a href="${escapeHtml(link)}">Reset password</a></p></body></html>`;
  await sendEmail(store, user.email, "Reset your Checkmate password", html);
}

function text(message: AlertMessage) {
  return [message.content.title, message.content.summary, "", `Monitor: ${message.monitor.name}`, `URL: ${message.monitor.url}`, `Type: ${message.monitor.type}`, `Status: ${message.monitor.status}`, ...message.content.details, "", `Checkmate | ${message.content.timestamp.toISOString()}`].join("\n");
}

async function request(url: string, init: RequestInit): Promise<boolean> {
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) return false;
  const response = await fetch(parsed, { ...init, signal: AbortSignal.timeout(15_000), redirect: "error" });
  return response.ok;
}

async function deliver(store: Store, source: Document, message: AlertMessage): Promise<boolean> {
  const notification = { ...source };
  if (notification.accessToken?.startsWith("v1.")) notification.accessToken = await decrypt(store.env.ENCRYPTION_KEY, notification.accessToken);
  const content = text(message), title = message.content.title;
  switch (notification.type) {
    case "email": {
      const html = `<!doctype html><html><body><h2>${escapeHtml(title)}</h2><p>${escapeHtml(message.content.summary)}</p><pre>${escapeHtml(content)}</pre></body></html>`;
      return Boolean(await sendEmail(store, notification.address, `[Checkmate] ${title}`, html));
    }
    case "slack": return request(notification.address, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: content }) });
    case "discord": return request(notification.address, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: content.slice(0, 2000), embeds: [{ title, description: message.content.summary, color: message.severity === "critical" ? 0xef4444 : message.severity === "success" ? 0x22c55e : 0x3b82f6, timestamp: message.content.timestamp.toISOString() }] }) });
    case "webhook": return request(notification.address, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: content, severity: message.severity, type: message.type, monitor: message.monitor, timestamp: message.content.timestamp }) });
    case "rocket_chat": return request(notification.address, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: content }) });
    case "teams": return request(notification.address, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ "@type": "MessageCard", "@context": "https://schema.org", summary: title, themeColor: message.severity === "critical" ? "EF4444" : "3B82F6", sections: [{ activityTitle: title, text: escapeHtml(content) }] }) });
    case "pager_duty": return request("https://events.pagerduty.com/v2/enqueue", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ routing_key: notification.address, dedup_key: `checkmate-${message.monitor.id}`, event_action: ["monitor_up", "threshold_resolved", "container_resolved"].includes(message.type) ? "resolve" : "trigger", payload: { summary: `${title} - ${message.content.summary}`, severity: message.severity === "success" ? "info" : message.severity, source: message.monitor.url, timestamp: message.content.timestamp.toISOString(), custom_details: { monitor_name: message.monitor.name, monitor_url: message.monitor.url, monitor_status: message.monitor.status } } }) });
    case "telegram": return request(`https://api.telegram.org/bot${encodeURIComponent(notification.accessToken)}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: notification.address, text: content.slice(0, 4096) }) });
    case "pushover": return request("https://api.pushover.net/1/messages.json", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: notification.accessToken, user: notification.address, title, message: content.slice(0, 1024) }) });
    case "signalgrid": return request("https://api.signalgrid.co/v1/push", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_key: notification.accessToken, channel: notification.address, title, body: content, type: message.severity === "critical" ? "CRIT" : message.severity === "warning" ? "WARN" : message.severity === "success" ? "SUCCESS" : "INFO", critical: "false" }) });
    case "twilio": return request(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(notification.accountSid)}/Messages.json`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${btoa(`${notification.accountSid}:${notification.accessToken}`)}` }, body: new URLSearchParams({ To: notification.phone, From: notification.twilioPhoneNumber, Body: content.slice(0, 1500) }) });
    case "ntfy": {
      const headers: Record<string, string> = { "Content-Type": "text/plain", Title: title.slice(0, 200), Priority: message.severity === "critical" ? "high" : message.severity === "success" ? "low" : "default", Tags: message.severity === "critical" ? "rotating_light" : message.severity === "success" ? "white_check_mark" : "information_source" };
      if (notification.ntfyAuthType === "token") headers.Authorization = `Bearer ${notification.accessToken}`;
      if (notification.ntfyAuthType === "basic") headers.Authorization = `Basic ${btoa(`${notification.ntfyUsername}:${notification.accessToken}`)}`;
      return request(`${notification.address.replace(/\/$/, "")}/${encodeURIComponent(notification.topic)}`, { method: "POST", headers, body: content });
    }
    case "matrix": {
      let roomId = notification.roomId;
      const headers = { "Content-Type": "application/json", Authorization: `Bearer ${notification.accessToken}` };
      if (roomId.startsWith("#")) {
        const response = await fetch(`${notification.homeserverUrl.replace(/\/$/, "")}/_matrix/client/v3/directory/room/${encodeURIComponent(roomId)}`, { headers, signal: AbortSignal.timeout(10_000) });
        if (!response.ok) return false;
        roomId = (await response.json() as any).room_id;
      }
      return request(`${notification.homeserverUrl.replace(/\/$/, "")}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${crypto.randomUUID()}`, { method: "PUT", headers, body: JSON.stringify({ msgtype: "m.text", body: content, format: "org.matrix.custom.html", formatted_body: `<h2>${escapeHtml(title)}</h2><pre>${escapeHtml(content)}</pre>` }) });
    }
    default: return false;
  }
}

export async function sendMonitorNotification(store: Store, monitor: Monitor, check: Check, event: "down" | "up" | "breached" | "resolved", breaches?: Record<string, boolean>) {
  const titles = { down: `${monitor.name} is down`, up: `${monitor.name} has recovered`, breached: `${monitor.name} threshold breached`, resolved: `${monitor.name} thresholds recovered` };
  const message: AlertMessage = {
    type: event === "down" ? "monitor_down" : event === "up" ? "monitor_up" : event === "breached" ? "threshold_breach" : "threshold_resolved",
    severity: event === "down" || event === "breached" ? "critical" : "success",
    monitor: { id: monitor.id, name: monitor.name, url: monitor.url, type: monitor.type, status: monitor.status },
    content: { title: titles[event], summary: check.message, details: breaches ? Object.entries(breaches).filter(([, value]) => value).map(([key]) => `${key.toUpperCase()} threshold breached`) : [], timestamp: new Date(check.createdAt) },
    clientHost: store.env.CLIENT_HOST, metadata: { teamId: monitor.teamId },
  };
  for (const notificationId of monitor.notifications) {
    const notification = await store.getDoc("notifications", notificationId, monitor.teamId, true);
    if (!notification) continue;
    try { const sent = await deliver(store, notification, message); if (!sent) await store.log("warn", "Notification delivery failed", { notificationId, monitorId: monitor.id }); }
    catch (error) { await store.log("warn", "Notification delivery failed", { notificationId, monitorId: monitor.id, error: error instanceof Error ? error.message : String(error) }); }
  }
}

const safeNotification = (notification: Document): Document => {
  const result: Record<string, any> = { ...notification, accessTokenSet: Boolean(notification.accessToken) };
  delete result.accessToken;
  return result as Document;
};
async function parseNotification(c: AppContext, existing?: Document) {
  const raw = await body(c), parsed = notificationSchema.safeParse({ ...existing, ...raw });
  if (!parsed.success) throw new HttpError(400, "Invalid notification", parsed.error.issues);
  const value: Record<string, any> = { ...raw, ...parsed.data };
  if (value.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.address || "")) throw new HttpError(400, "Valid email address is required");
  if (["webhook", "slack", "discord", "rocket_chat", "teams", "ntfy"].includes(value.type)) {
    const url = new URL(value.address);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new HttpError(400, "A credential-free HTTP(S) URL is required");
  }
  if (value.accessToken && !value.accessToken.startsWith("v1.")) value.accessToken = await encrypt(c.env.ENCRYPTION_KEY, value.accessToken);
  if (existing && !raw.accessToken) value.accessToken = existing.accessToken;
  delete value.id; delete value.teamId; delete value.userId; delete value.createdAt; delete value.updatedAt; delete value.accessTokenSet;
  return value;
}

export function registerNotificationRoutes(app: any) {
  for (const prefix of ["notifications", "settings"]) {
    app.use(`/api/v1/${prefix}`, jwtMiddleware);
    app.use(`/api/v1/${prefix}/*`, jwtMiddleware);
  }
  app.post("/api/v1/notifications", admin, async (c: AppContext) => { const actor = c.get("user")!, store = new Store(c.env), value = await parseNotification(c), notification = await store.putDoc("notifications", { ...value, userId: actor.id }, actor.teamId); return ok(c, "Notification created successfully", safeNotification(notification)); });
  app.get("/api/v1/notifications/team", async (c: AppContext) => { const store = new Store(c.env), items = await store.docs("notifications", c.get("user")!.teamId); return ok(c, "Notifications fetched successfully", items.map(safeNotification)); });
  app.get("/api/v1/notifications/:id", async (c: AppContext) => { const store = new Store(c.env), notification = await store.getDoc("notifications", param(c, "id"), c.get("user")!.teamId, true); return notification ? ok(c, "Notification fetched successfully", safeNotification(notification)) : fail(c, "Notification not found", 404); });
  app.patch("/api/v1/notifications/:id", admin, async (c: AppContext) => { const actor = c.get("user")!, store = new Store(c.env), existing = await store.getDoc("notifications", param(c, "id"), actor.teamId, true); if (!existing) return fail(c, "Notification not found", 404); const value = await parseNotification(c, existing), notification = await store.putDoc("notifications", { ...existing, ...value }, actor.teamId); return ok(c, "Notification updated successfully", safeNotification(notification)); });
  app.delete("/api/v1/notifications/:id", admin, async (c: AppContext) => { const store = new Store(c.env), existing = await store.getDoc("notifications", param(c, "id"), c.get("user")!.teamId); if (!existing) return fail(c, "Notification not found", 404); await store.deleteDoc("notifications", existing.id, existing.teamId); return ok(c, "Notification deleted successfully"); });
  app.post("/api/v1/notifications/test", admin, async (c: AppContext) => { const actor = c.get("user")!, store = new Store(c.env), value = await parseNotification(c), notification = { ...value, id: "test", teamId: actor.teamId, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as Document; const monitor: Monitor = { id: "test", name: "Test monitor", url: "https://example.com", type: "http", status: "up", teamId: actor.teamId } as Monitor; const check: Check = { id: "test", metadata: { monitorId: "test", teamId: actor.teamId, type: "http" }, status: true, responseTime: 0, statusCode: 200, message: "This is a test notification from Checkmate", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }; try { await sendMonitorNotification(store, { ...monitor, notifications: [] }, check, "up"); const sent = await deliver(store, notification, { type: "test", severity: "info", monitor: { id: "test", name: "Monitoring System", url: "https://example.com", type: "http", status: "up" }, content: { title: "Checkmate test notification", summary: check.message, details: [], timestamp: new Date() }, clientHost: c.env.CLIENT_HOST, metadata: { teamId: actor.teamId } }); return c.json({ success: sent, msg: sent ? "Notification sent successfully" : "Notification could not be sent — check the destination details." }); } catch (error) { return c.json({ success: false, msg: error instanceof Error ? error.message : String(error) }); } });
  app.post("/api/v1/notifications/test/all", admin, async (c: AppContext) => { const actor = c.get("user")!, input = await body(c), store = new Store(c.env), monitor = await store.monitor(input.monitorId, actor.teamId, true); if (!monitor) return fail(c, "Monitor not found", 404); if (!monitor.notifications.length) return fail(c, "No notifications configured", 400); const check: Check = { id: "test", metadata: { monitorId: monitor.id, teamId: actor.teamId, type: monitor.type }, status: true, responseTime: 0, statusCode: 200, message: "This is a test notification from Checkmate", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }; await sendMonitorNotification(store, monitor, check, "up"); return ok(c, "All notifications sent successfully"); });

  app.get("/api/v1/settings", async (c: AppContext) => { const store = new Store(c.env), settings = await store.settings(true), globalProxy = settings.globalProxyEnabled && settings.globalProxyId ? await store.getDoc("proxies", settings.globalProxyId, c.get("user")!.teamId) : null; const sanitized = { ...settings }; delete sanitized.pagespeedApiKey; delete sanitized.systemEmailPassword; delete sanitized.jwtSecret; delete sanitized.telemetryInstanceId; return ok(c, "App settings fetched successfully", { pagespeedKeySet: Boolean(settings.pagespeedApiKey || c.env.PAGESPEED_API_KEY), emailPasswordSet: Boolean(settings.systemEmailPassword), globalProxy: globalProxy ? { id: globalProxy.id, name: globalProxy.name, host: globalProxy.host, port: globalProxy.port } : null, settings: sanitized }); });
  app.patch("/api/v1/settings", admin, async (c: AppContext) => { const store = new Store(c.env), input = await body(c), current = await store.settings(true), allowed = ["checkTTL", "language", "systemEmailHost", "systemEmailPort", "systemEmailAddress", "systemEmailDisplayName", "systemEmailUser", "systemEmailConnectionHost", "systemEmailTLSServername", "systemEmailSecure", "systemEmailPool", "systemEmailIgnoreTLS", "systemEmailRequireTLS", "systemEmailRejectUnauthorized", "showURL", "globalThresholds", "globalProxyEnabled", "globalProxyId", "egressCheckEnabled", "egressCheckTargets"]; const updates: Record<string, any> = {}; for (const key of allowed) if (input[key] !== undefined) updates[key] = input[key]; if (input.pagespeedApiKey) updates.pagespeedApiKey = await encrypt(c.env.ENCRYPTION_KEY, input.pagespeedApiKey); if (input.systemEmailPassword) updates.systemEmailPassword = await encrypt(c.env.ENCRYPTION_KEY, input.systemEmailPassword); if (updates.checkTTL !== undefined && (!Number.isInteger(updates.checkTTL) || updates.checkTTL < 1 || updates.checkTTL > 366)) return fail(c, "Check retention must be between 1 and 366 days"); if (updates.egressCheckTargets) updates.egressCheckTargets = updates.egressCheckTargets.slice(0, 10).map((value: string) => new URL(value).toString()); const settings = await store.putDoc("settings", { ...current, ...updates }); const sanitized = { ...settings }; delete sanitized.pagespeedApiKey; delete sanitized.systemEmailPassword; return ok(c, "App settings updated successfully", { pagespeedKeySet: Boolean(settings.pagespeedApiKey), emailPasswordSet: Boolean(settings.systemEmailPassword), globalProxy: null, settings: sanitized }); });
  app.post("/api/v1/settings/test-email", admin, async (c: AppContext) => { const store = new Store(c.env), input = await body(c); if (!input.to) return fail(c, "Recipient is required"); const result = await sendEmail(store, input.to, "This is a test email from Checkmate", "<h2>Checkmate test email</h2><p>Your Monitoring System email configuration works.</p>", input); return ok(c, "Test email sent successfully", { messageId: result.messageId || randomToken(8) }); });
}
