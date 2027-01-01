import { z } from "zod";
import { jwtMiddleware, roles } from "./auth";
import { hmac } from "./crypto";
import { Store } from "./db";
import { emailConfigured, sendSystemEmail } from "./email";
import { templateOverrides } from "./email-customization";
import { safeHttpUrl, subscriberMaintenanceEmail, subscriberStatusEmail, subscriptionConfirmEmail, type PageBrand, type RenderedEmail } from "./email-templates";
import type { AppContext, Env } from "./env";
import type { Document } from "./types";
import { body, clampInt, fail, HttpError, id, nowIso, ok, param, safeEqual } from "./utils";

type Bindings = Env["Bindings"];
type Subscriber = { id: string; status_page_id: string; team_id: string; email: string; confirmed_at: string | null; confirm_sent_ms: number; created_at: string };
type StatusEvent = { monitorId: string; monitorName: string; event: "down" | "up"; at: string };
type MaintenanceEvent = { windowId: string; name: string; start: string; end: string; repeat: number; durationUnit: string; monitors: { id: string; name: string }[] };

const admin = roles("admin", "superadmin");
const CONFIRM_TTL_MS = 48 * 3_600_000;
const RESEND_AFTER_MS = 10 * 60_000;
const PAGE_HOURLY_CONFIRMATIONS = 30;
const MAX_SUBSCRIBERS = 5_000;
const JOB_TTL_MS = 24 * 3_600_000;
const mailbox = z.email().max(254).regex(/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+$/);
const pageFromRow = (row: Record<string, any>): Document => ({ ...JSON.parse(row.data), id: row.id, teamId: row.team_id, url: row.url, customDomain: row.custom_domain });

const tokenKey = (env: Bindings) => hmac(env.JWT_SECRET, "checkmate-status-subscriber-v1");
const signature = async (env: Bindings, purpose: string, subscriber: Pick<Subscriber, "id" | "email" | "status_page_id">, extra = "") =>
  hmac(await tokenKey(env), [purpose, subscriber.id, subscriber.status_page_id, subscriber.email.toLowerCase(), extra].join("\n"));
export async function subscriberToken(env: Bindings, purpose: "confirm" | "unsubscribe", subscriber: Subscriber) {
  const extra = purpose === "confirm" ? String(subscriber.confirm_sent_ms) : "";
  return `${subscriber.id}.${await signature(env, purpose, subscriber, extra)}`;
}

async function subscriberFromToken(env: Bindings, purpose: "confirm" | "unsubscribe", token: unknown): Promise<Subscriber | null> {
  const match = /^([a-f0-9]{24})\.([A-Za-z0-9_-]{43})$/.exec(String(token ?? ""));
  if (!match) throw new HttpError(400, "Invalid or expired link");
  const row = await env.DB.prepare("SELECT * FROM status_page_subscribers WHERE id=?").bind(match[1]).first<Subscriber>();
  if (!row) return null;
  const expected = await signature(env, purpose, row, purpose === "confirm" ? String(row.confirm_sent_ms) : "");
  if (!safeEqual(expected, match[2]!)) throw new HttpError(400, "Invalid or expired link");
  return row;
}

function appBase(env: Bindings, origin?: string) {
  return (safeHttpUrl(env.CLIENT_HOST) ?? safeHttpUrl(origin) ?? "http://localhost").replace(/\/$/, "");
}
function brand(env: Bindings, page: Document, origin?: string): PageBrand {
  const base = appBase(env, origin);
  return {
    companyName: page.companyName, color: page.color, timezone: page.timezone,
    pageUrl: page.customDomain ? `https://${page.customDomain}/` : `${base}/status/public/${encodeURIComponent(page.url)}`,
    logoUrl: page.logoKey ? `${base}/api/v1/status-page/${encodeURIComponent(page.url)}/logo` : null,
  };
}
const linkFor = (env: Bindings, action: "confirm" | "unsubscribe", token: string, origin?: string) =>
  `${appBase(env, origin)}/status-subscription/${action}?token=${encodeURIComponent(token)}`;

async function sendToSubscriber(store: Store, page: Document, subscriber: Subscriber, render: (unsubscribeUrl: string) => RenderedEmail) {
  const token = await subscriberToken(store.env, "unsubscribe", subscriber), unsubscribeUrl = linkFor(store.env, "unsubscribe", token);
  const oneClick = `${appBase(store.env)}/api/v1/status-page-subscriptions/unsubscribe?token=${encodeURIComponent(token)}`;
  const email = render(unsubscribeUrl);
  await sendSystemEmail(store, subscriber.email, email.subject, email.html, undefined, {
    text: email.text, headers: { "List-Unsubscribe": `<${oneClick}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  });
}

export async function subscriptionsAvailable(store: Store, page: Document) {
  return Boolean(page.isPublished && page.subscriptionsEnabled) && await emailConfigured(store);
}

async function publishedPage(env: Bindings, url: string) {
  const row = await env.DB.prepare("SELECT * FROM status_pages WHERE url=? AND json_extract(data,'$.isPublished')=1").bind(url).first<Record<string, any>>();
  return row ? pageFromRow(row) : null;
}

export async function enqueueStatusPageEvent(store: Store, teamId: string, monitorIds: string[], kind: "status" | "maintenance", payload: StatusEvent | MaintenanceEvent) {
  if (!monitorIds.length) return;
  try {
    await store.env.DB.prepare(`INSERT INTO subscriber_deliveries(id,status_page_id,kind,payload,cursor,created_ms)
      SELECT lower(hex(randomblob(12))), sp.id, ?, ?, '', ? FROM status_pages sp
      WHERE sp.team_id=? AND json_extract(sp.data,'$.isPublished')=1 AND json_extract(sp.data,'$.subscriptionsEnabled')=1
        AND EXISTS(SELECT 1 FROM json_each(sp.data,'$.monitors') m WHERE m.value IN (SELECT value FROM json_each(?)))
        AND EXISTS(SELECT 1 FROM status_page_subscribers s WHERE s.status_page_id=sp.id AND s.confirmed_at IS NOT NULL)`)
      .bind(kind, JSON.stringify(payload), Date.now(), teamId, JSON.stringify(monitorIds)).run();
  } catch (error) {
    await store.log("warn", "Status-page subscriber event could not be queued", { kind, error: error instanceof Error ? error.message : String(error) });
  }
}

export function enqueueMaintenanceAnnouncement(store: Store, teamId: string, window: Document, monitors: { id: string; name: string }[]) {
  const ended = !(Date.parse(window.end) > Date.now()) && !(Number(window.repeat) > 0);
  if (window.active === false || ended) return Promise.resolve();
  return enqueueStatusPageEvent(store, teamId, monitors.map(item => item.id), "maintenance", {
    windowId: window.id, name: window.name, start: window.start, end: window.end, repeat: Number(window.repeat) || 0, durationUnit: String(window.durationUnit || ""), monitors,
  });
}

// Sends a bounded number of subscriber emails per cron tick so Free-plan subrequest and CPU limits hold.
export async function processSubscriberDeliveries(env: Bindings) {
  const store = new Store(env), now = Date.now();
  await env.DB.prepare("DELETE FROM status_page_subscribers WHERE confirmed_at IS NULL AND confirm_sent_ms < ?").bind(now - CONFIRM_TTL_MS).run();
  await env.DB.prepare("DELETE FROM subscriber_deliveries WHERE created_ms < ?").bind(now - JOB_TTL_MS).run();
  let budget = clampInt(env.SUBSCRIBER_EMAIL_BATCH, 5, 0, 25);
  if (!budget) return;
  const jobs = (await env.DB.prepare("SELECT * FROM subscriber_deliveries ORDER BY created_ms LIMIT 5").all<Record<string, any>>()).results;
  if (!jobs.length) return;
  if (!await emailConfigured(store)) {
    await env.DB.prepare("DELETE FROM subscriber_deliveries").run();
    await store.log("warn", "Status-page subscriber emails were dropped because email is not configured");
    return;
  }
  const overrides = await templateOverrides(store);
  for (const job of jobs) {
    if (budget <= 0) break;
    const row = await env.DB.prepare("SELECT * FROM status_pages WHERE id=?").bind(job.status_page_id).first<Record<string, any>>();
    const page = row ? pageFromRow(row) : null;
    if (!page?.isPublished || !page.subscriptionsEnabled) { await env.DB.prepare("DELETE FROM subscriber_deliveries WHERE id=?").bind(job.id).run(); continue; }
    const payload = JSON.parse(job.payload), pageBrand = brand(env, page);
    const render = job.kind === "maintenance"
      ? (() => {
        const services = (payload as MaintenanceEvent).monitors.filter(item => page.monitors.includes(item.id)).map(item => item.name);
        return (unsubscribeUrl: string) => subscriberMaintenanceEmail(pageBrand, { ...payload, services, unsubscribeUrl }, overrides);
      })()
      : (unsubscribeUrl: string) => subscriberStatusEmail(pageBrand, { ...(payload as StatusEvent), unsubscribeUrl }, overrides);
    const limit = budget;
    const batch = (await env.DB.prepare("SELECT * FROM status_page_subscribers WHERE status_page_id=? AND confirmed_at IS NOT NULL AND id > ? ORDER BY id LIMIT ?")
      .bind(page.id, job.cursor, limit).all<Subscriber>()).results;
    let cursor = job.cursor as string, stop = false;
    for (const subscriber of batch) {
      try { await sendToSubscriber(store, page, subscriber, render); }
      catch (error) {
        // Configuration errors affect every recipient; drop the job instead of retrying each minute.
        if (error instanceof HttpError && error.status < 500) { stop = true; await store.log("warn", "Status-page subscriber delivery stopped", { statusPageId: page.id, error: error.message }); break; }
        await store.log("warn", "Status-page subscriber email failed", { statusPageId: page.id, subscriberId: subscriber.id, error: error instanceof Error ? error.message : String(error) });
      }
      cursor = subscriber.id; budget--;
    }
    if (stop || batch.length < limit) await env.DB.prepare("DELETE FROM subscriber_deliveries WHERE id=?").bind(job.id).run();
    else await env.DB.prepare("UPDATE subscriber_deliveries SET cursor=? WHERE id=?").bind(cursor, job.id).run();
  }
}

export function registerSubscriberRoutes(app: any) {
  app.post("/api/v1/status-page/:url/subscribe", async (c: AppContext) => {
    const store = new Store(c.env), page = await publishedPage(c.env, param(c, "url"));
    if (!page || !await subscriptionsAvailable(store, page)) return fail(c, "Email updates are not available for this status page", 404);
    const input = await body(c, 4096), accepted = () => ok(c, "Check your inbox to confirm your subscription");
    if (typeof input.website === "string" && input.website.trim()) return accepted();
    const parsed = mailbox.safeParse(String(input.email ?? "").trim());
    if (!parsed.success) return fail(c, "Enter a valid email address");
    const email = parsed.data.toLowerCase(), now = Date.now();
    const stats = await c.env.DB.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN confirm_sent_ms > ? THEN 1 ELSE 0 END) AS recent FROM status_page_subscribers WHERE status_page_id=?")
      .bind(now - 3_600_000, page.id).first<{ total: number; recent: number | null }>();
    const existing = await c.env.DB.prepare("SELECT * FROM status_page_subscribers WHERE status_page_id=? AND email=?").bind(page.id, email).first<Subscriber>();
    if (existing?.confirmed_at || (existing && now - existing.confirm_sent_ms < RESEND_AFTER_MS)) return accepted();
    if (Number(stats?.recent || 0) >= PAGE_HOURLY_CONFIRMATIONS) return fail(c, "Too many subscription requests. Try again later.", 429);
    if (!existing && Number(stats?.total || 0) >= MAX_SUBSCRIBERS) return fail(c, "This status page is not accepting new subscribers", 409);
    const subscriber: Subscriber = existing
      ? { ...existing, confirm_sent_ms: now }
      : { id: id(), status_page_id: page.id, team_id: page.teamId!, email, confirmed_at: null, confirm_sent_ms: now, created_at: nowIso() };
    if (existing) await c.env.DB.prepare("UPDATE status_page_subscribers SET confirm_sent_ms=? WHERE id=?").bind(now, existing.id).run();
    else await c.env.DB.prepare("INSERT INTO status_page_subscribers(id,status_page_id,team_id,email,confirmed_at,confirm_sent_ms,created_at) VALUES(?,?,?,?,NULL,?,?) ON CONFLICT(status_page_id,email) DO NOTHING")
      .bind(subscriber.id, subscriber.status_page_id, subscriber.team_id, subscriber.email, now, subscriber.created_at).run();
    const origin = new URL(c.req.url).origin;
    const email_ = subscriptionConfirmEmail(brand(c.env, page, origin), linkFor(c.env, "confirm", await subscriberToken(c.env, "confirm", subscriber), origin), await templateOverrides(new Store(c.env), origin));
    try { await sendSystemEmail(store, email, email_.subject, email_.html, undefined, { text: email_.text }); }
    catch {
      if (!existing) await c.env.DB.prepare("DELETE FROM status_page_subscribers WHERE id=? AND confirmed_at IS NULL").bind(subscriber.id).run();
      return fail(c, "We could not send the confirmation email. Try again later.", 502);
    }
    return accepted();
  });

  app.post("/api/v1/status-page-subscriptions/confirm", async (c: AppContext) => {
    const input = await body(c, 4096), subscriber = await subscriberFromToken(c.env, "confirm", input.token);
    if (!subscriber || Date.now() - subscriber.confirm_sent_ms > CONFIRM_TTL_MS) return fail(c, "Invalid or expired link", 400);
    const row = await c.env.DB.prepare("SELECT * FROM status_pages WHERE id=?").bind(subscriber.status_page_id).first<Record<string, any>>();
    if (!subscriber.confirmed_at) await c.env.DB.prepare("UPDATE status_page_subscribers SET confirmed_at=? WHERE id=?").bind(nowIso(), subscriber.id).run();
    const page = row ? pageFromRow(row) : null;
    return ok(c, "Your subscription is confirmed", { companyName: page?.companyName ?? null, url: page?.isPublished ? page.url : null });
  });

  // Accepts RFC 8058 one-click POSTs (token in the query) and the confirmation page (token in the JSON body).
  app.post("/api/v1/status-page-subscriptions/unsubscribe", async (c: AppContext) => {
    const contentType = c.req.header("content-type") || "";
    const token = c.req.query("token") ?? (/json/i.test(contentType) ? (await body(c, 4096)).token : undefined);
    const subscriber = await subscriberFromToken(c.env, "unsubscribe", token);
    if (subscriber) await c.env.DB.prepare("DELETE FROM status_page_subscribers WHERE id=?").bind(subscriber.id).run();
    return ok(c, "You have been unsubscribed");
  });

  app.get("/api/v1/status-page/:url/logo", async (c: AppContext) => {
    const page = await publishedPage(c.env, param(c, "url"));
    const object = page?.logoKey ? await c.env.FILES.get(page.logoKey) : null;
    if (!object) return fail(c, "Logo not found", 404);
    return new Response(object.body, { headers: {
      "Content-Type": /^image\/(png|jpeg|gif|webp)$/.test(page!.logoContentType) ? page!.logoContentType : "application/octet-stream",
      "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox", "Cross-Origin-Resource-Policy": "cross-origin",
    } });
  });

  app.get("/api/v1/status-page/:id/subscribers", jwtMiddleware, admin, async (c: AppContext) => {
    const teamId = c.get("user")!.teamId;
    const page = await c.env.DB.prepare("SELECT id FROM status_pages WHERE id=? AND team_id=?").bind(param(c, "id"), teamId).first();
    if (!page) return fail(c, "Status page not found", 404);
    const rows = (await c.env.DB.prepare("SELECT id,email,confirmed_at,created_at FROM status_page_subscribers WHERE status_page_id=? AND team_id=? ORDER BY created_at DESC LIMIT 500")
      .bind(param(c, "id"), teamId).all<Record<string, any>>()).results;
    const counts = await c.env.DB.prepare("SELECT COUNT(*) AS total, COUNT(confirmed_at) AS confirmed FROM status_page_subscribers WHERE status_page_id=? AND team_id=?").bind(param(c, "id"), teamId).first<{ total: number; confirmed: number }>();
    return ok(c, "Subscribers retrieved successfully", {
      total: Number(counts?.total || 0), confirmed: Number(counts?.confirmed || 0), emailConfigured: await emailConfigured(new Store(c.env)),
      subscribers: rows.map(row => ({ id: row.id, email: row.email, confirmed: Boolean(row.confirmed_at), createdAt: row.created_at })),
    });
  });

  app.delete("/api/v1/status-page/:id/subscribers/:subscriberId", jwtMiddleware, admin, async (c: AppContext) => {
    const result = await c.env.DB.prepare("DELETE FROM status_page_subscribers WHERE id=? AND status_page_id=? AND team_id=?").bind(param(c, "subscriberId"), param(c, "id"), c.get("user")!.teamId).run();
    return result.meta.changes ? ok(c, "Subscriber removed") : fail(c, "Subscriber not found", 404);
  });
}
