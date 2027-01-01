import { z } from "zod";
import { jwtMiddleware, roles } from "./auth";
import { b64, sha256, verifyJwt } from "./crypto";
import { Store } from "./db";
import type { AppContext } from "./env";
import { groupStatusPageMonitors } from "./status-page-groups";
import { subscriptionsAvailable } from "./subscribers";
import type { Document, Monitor } from "./types";
import { asArray, body, fail, HttpError, id, nowIso, ok, param, parseJson } from "./utils";

const admin = roles("admin", "superadmin");
const THEMES = ["refined", "modern", "bold", "editorial", "minimal"] as const;
const TYPES = ["uptime", "infrastructure"] as const;
const RANGES = ["latest", "30d", "60d", "90d"] as const;
const RANGE_DAYS: Record<string, number> = { "30d": 30, "60d": 60, "90d": 90 };
const bool = (value: unknown) => value === true || value === "true" || value === "1" || value === 1;
const tagIds = (value: unknown): string[] => [...new Set(asArray(parseJson(value, [] as string[])).map(String))];
const slug = z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/);
const domainPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function normalizeDomain(value: unknown): string | null {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const trimmed = String(value).trim().toLowerCase().replace(/^https?:\/\//, "");
  const hostname = trimmed.split("/")[0]?.split(":")[0] || "";
  if (!domainPattern.test(hostname)) throw new HttpError(400, "Enter a valid custom domain");
  return hostname;
}

function timezone(value: unknown): string {
  const zone = String(value || "Etc/UTC");
  try { new Intl.DateTimeFormat("en", { timeZone: zone }).format(); }
  catch { throw new HttpError(400, "Invalid timezone"); }
  return zone;
}

function externalCss(css: string): boolean {
  let malformed = css.includes("\0");
  const normalized = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\\([0-9a-f]{1,6}\s?|.)/gi, (_, value: string) => {
    const hex = /^[0-9a-f]/i.test(value) ? value.trim() : "";
    if (!hex) return value;
    const codePoint = Number.parseInt(hex, 16);
    if (!Number.isInteger(codePoint) || codePoint === 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) { malformed = true; return "\ufffd"; }
    return String.fromCodePoint(codePoint);
  });
  return malformed || /@import|url\s*\(\s*["']?\s*(?:https?:|\/\/)|expression\s*\(|javascript\s*:/i.test(normalized);
}

async function parsePage(c: AppContext, existing?: Document) {
  const raw = await body(c, 4_200_000);
  const input: Record<string, any> = {
    companyName: String(raw.companyName ?? existing?.companyName ?? "").trim(),
    url: String(raw.url ?? existing?.url ?? ""),
    customDomain: normalizeDomain(raw.customDomain !== undefined ? raw.customDomain : existing?.customDomain),
    timezone: timezone(raw.timezone ?? existing?.timezone),
    color: String(raw.color ?? existing?.color ?? "#4169E1").slice(0, 32),
    monitors: asArray(raw.monitors ?? existing?.monitors).map(String),
    type: asArray(raw.type ?? existing?.type ?? ["uptime"]).map(String),
    isPublished: bool(raw.isPublished ?? existing?.isPublished),
    showCharts: bool(raw.showCharts ?? existing?.showCharts),
    showUptimePercentage: bool(raw.showUptimePercentage ?? existing?.showUptimePercentage),
    showAdminLoginLink: bool(raw.showAdminLoginLink ?? existing?.showAdminLoginLink),
    showInfrastructure: bool(raw.showInfrastructure ?? existing?.showInfrastructure),
    subscriptionsEnabled: bool(raw.subscriptionsEnabled ?? existing?.subscriptionsEnabled),
    groupMonitorsByTag: bool(raw.groupMonitorsByTag ?? existing?.groupMonitorsByTag),
    tagGroupOrder: tagIds(raw.tagGroupOrder ?? existing?.tagGroupOrder ?? []),
    hiddenTagIds: tagIds(raw.hiddenTagIds ?? existing?.hiddenTagIds ?? []),
    showMonitorsInAllTagGroups: bool(raw.showMonitorsInAllTagGroups ?? existing?.showMonitorsInAllTagGroups),
    untaggedGroupPosition: String(raw.untaggedGroupPosition ?? existing?.untaggedGroupPosition ?? "last"),
    customCSS: String(raw.customCSS ?? existing?.customCSS ?? ""),
    theme: String(raw.theme ?? existing?.theme ?? "refined"),
    themeMode: String(raw.themeMode ?? existing?.themeMode ?? "auto"),
  };
  const result = z.object({
    companyName: z.string().min(1).max(200), url: slug,
    customDomain: z.string().nullable(), timezone: z.string().max(100), color: z.string().max(32),
    monitors: z.array(z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)).min(1).max(500),
    type: z.array(z.enum(TYPES)).min(1).max(2), isPublished: z.boolean(), showCharts: z.boolean(),
    showUptimePercentage: z.boolean(), showAdminLoginLink: z.boolean(), showInfrastructure: z.boolean(), subscriptionsEnabled: z.boolean(),
    groupMonitorsByTag: z.boolean(), showMonitorsInAllTagGroups: z.boolean(),
    tagGroupOrder: z.array(z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)).max(1000),
    hiddenTagIds: z.array(z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)).max(1000),
    untaggedGroupPosition: z.enum(["first", "last", "hidden"]),
    customCSS: z.string().max(100_000).refine(value => !externalCss(value), "External CSS resources are not allowed"),
    theme: z.enum(THEMES), themeMode: z.enum(["auto", "light", "dark"]),
  }).safeParse(input);
  if (!result.success) throw new HttpError(400, "Invalid status page", result.error.issues.map(issue => ({ path: issue.path, message: issue.message })));
  const store = new Store(c.env), teamId = existing?.teamId || c.get("user")!.teamId;
  const selectedTagIds = new Set<string>();
  for (const monitorId of result.data.monitors) {
    const monitor = await store.monitor(monitorId, teamId);
    if (!monitor) throw new HttpError(400, "Every status-page monitor must belong to your team");
    for (const tagId of monitor.tags || []) selectedTagIds.add(tagId);
  }
  for (const tagId of [...result.data.tagGroupOrder, ...result.data.hiddenTagIds]) {
    if (!selectedTagIds.has(tagId)) throw new HttpError(400, "Tag grouping settings must reference tags on the selected monitors");
  }
  let clientHost: string | null = null;
  try { clientHost = normalizeDomain(c.env.CLIENT_HOST); } catch { /* Local development hosts need not be DNS names. */ }
  if (result.data.customDomain && result.data.customDomain === clientHost) throw new HttpError(400, "Custom domain cannot be the Checkmate application host");
  if (c.env.STATUS_PAGE_THEMES_ENABLED === "false") Object.assign(result.data, { theme: "refined", themeMode: "auto" });
  return { value: result.data, logo: raw.logo instanceof File ? raw.logo : undefined, removeLogo: raw.removeLogo === "true" || raw.removeLogo === true };
}

const pageFromRow = (row: Record<string, any>): Document => ({ ...JSON.parse(row.data), id: row.id, teamId: row.team_id, userId: row.user_id, url: row.url, customDomain: row.custom_domain, createdAt: row.created_at, updatedAt: row.updated_at });
async function byUrl(c: AppContext, url: string): Promise<Document | null> {
  const row = await c.env.DB.prepare("SELECT * FROM status_pages WHERE url=?").bind(url).first<Record<string, any>>();
  return row ? pageFromRow(row) : null;
}
async function byId(c: AppContext, pageId: string, teamId: string): Promise<Document | null> {
  const row = await c.env.DB.prepare("SELECT * FROM status_pages WHERE id=? AND team_id=?").bind(pageId, teamId).first<Record<string, any>>();
  return row ? pageFromRow(row) : null;
}
async function pageOutput(c: AppContext, page: Document): Promise<Document> {
  const { logoKey, logoContentType, ...value } = page;
  if (!logoKey) return value;
  const object = await c.env.FILES.get(logoKey);
  if (!object) return value;
  const data = b64(await object.arrayBuffer());
  return { ...value, logo: { data, contentType: logoContentType || "image/png" } };
}
async function saveLogo(c: AppContext, pageId: string, file: File) {
  if (!["image/png", "image/jpeg"].includes(file.type) || file.size > 3_145_728) throw new HttpError(400, "Logo must be a PNG or JPEG no larger than 3 MiB");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const png = bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
  const jpeg = bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if ((file.type === "image/png" && !png) || (file.type === "image/jpeg" && !jpeg)) throw new HttpError(400, "Logo contents do not match their image type");
  const logoKey = `status-pages/${pageId}/logo`;
  await c.env.FILES.put(logoKey, bytes, { httpMetadata: { contentType: file.type, cacheControl: "private, max-age=3600" } });
  return { logoKey, logoContentType: file.type };
}
async function insertPage(c: AppContext, page: Document) {
  await c.env.DB.prepare("INSERT INTO status_pages(id,team_id,user_id,url,custom_domain,data,created_ms,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)")
    .bind(page.id, page.teamId, page.userId, page.url, page.customDomain, JSON.stringify(page), Date.parse(page.createdAt), page.createdAt, page.updatedAt).run();
}
async function updatePage(c: AppContext, page: Document) {
  await c.env.DB.prepare("UPDATE status_pages SET url=?,custom_domain=?,data=?,updated_at=? WHERE id=? AND team_id=?")
    .bind(page.url, page.customDomain, JSON.stringify(page), page.updatedAt, page.id, page.teamId).run();
}

// Public pages only use the requester to let owners preview unpublished pages, so an absent,
// empty ("Bearer" from logged-out clients) or stale token is treated as an anonymous visitor.
async function requesterTeam(c: AppContext): Promise<string | undefined> {
  const token = /^Bearer\s+(\S+)$/.exec(c.req.header("Authorization") ?? "")?.[1];
  if (!token) return undefined;
  const payload = await verifyJwt(token, c.env.JWT_SECRET);
  if (!payload?.sub || payload.iss !== "checkmate-cloudflare") return undefined;
  const row = await c.env.DB.prepare("SELECT s.revoked_at,s.expires_at,u.team_id,u.token_version FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.user_id=?")
    .bind(await sha256(token), payload.sub).first<Record<string, any>>();
  if (!row || row.revoked_at || Number(row.expires_at) <= Date.now() || Number(row.token_version) !== Number(payload.tv)) return undefined;
  return row.team_id;
}

function dayKey(milliseconds: number, zone: string): string {
  const parts = new Intl.DateTimeFormat("en", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(milliseconds);
  const get = (type: string) => parts.find(part => part.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
async function dailyChecks(c: AppContext, page: Document, monitorId: string, days: number) {
  const start = Date.now() - days * 86_400_000, zone = page.timezone || "Etc/UTC", buckets = new Map<string, { total: number; up: number; response: number }>();
  let lastMs = start - 1, lastId = "";
  while (true) {
    const rows = await c.env.DB.prepare("SELECT id,status,response_time,created_ms FROM checks WHERE team_id=? AND monitor_id=? AND (created_ms>? OR (created_ms=? AND id>?)) ORDER BY created_ms ASC,id ASC LIMIT 5000")
      .bind(page.teamId, monitorId, lastMs, lastMs, lastId).all<Record<string, any>>();
    for (const row of rows.results) {
      const key = dayKey(Number(row.created_ms), zone), bucket = buckets.get(key) || { total: 0, up: 0, response: 0 };
      bucket.total++; bucket.up += Number(row.status) ? 1 : 0; bucket.response += Number(row.response_time || 0);
      buckets.set(key, bucket);
      lastMs = Number(row.created_ms); lastId = String(row.id);
    }
    if (rows.results.length < 5000) break;
  }
  return [...buckets].sort(([a], [b]) => a.localeCompare(b)).map(([date, bucket]) => ({ monitorId, date, totalChecks: bucket.total, upChecks: bucket.up, downChecks: bucket.total - bucket.up, avgResponseTime: bucket.total ? bucket.response / bucket.total : 0 }));
}
async function publicPayload(c: AppContext, page: Document, range: string) {
  const store = new Store(c.env), settings = await store.settings(true), selected: Monitor[] = [];
  for (const monitorId of page.monitors) {
    const monitor = await store.monitor(monitorId, page.teamId!, true);
    if (monitor) selected.push(monitor);
  }
  const grouped = page.groupMonitorsByTag
    ? groupStatusPageMonitors(page, selected, await store.docs("tags", page.teamId))
    : { monitors: selected, groups: [] };
  const output = [] as Record<string, any>[];
  for (const monitor of grouped.monitors) {
    const value: Record<string, any> = { id: monitor.id, name: monitor.name, type: monitor.type, status: monitor.status, uptimePercentage: monitor.uptimePercentage, recentChecks: range === "latest" ? monitor.recentChecks : monitor.type === "hardware" ? monitor.recentChecks.slice(-1) : [] };
    if (settings.showURL) Object.assign(value, { url: monitor.url, port: monitor.port });
    if (range !== "latest") value.dailyChecks = await dailyChecks(c, page, monitor.id, RANGE_DAYS[range]!);
    output.push(value);
  }
  const statusPage = { ...await pageOutput(c, page), subscriptionsAvailable: await subscriptionsAvailable(store, page) };
  const payload: Record<string, any> = { statusPage, monitors: output };
  if (page.groupMonitorsByTag) payload.monitorGroups = grouped.groups;
  if (range !== "latest") Object.assign(payload, { range, bucketTimezone: page.timezone || "Etc/UTC", checkTTLDays: settings.checkTTL });
  return payload;
}
async function publicPage(c: AppContext, page: Document, range: string, previewAllowed: boolean) {
  if (!page.isPublished && !previewAllowed) return fail(c, "This status page is not published", 404);
  if (page.isPublished) c.header("Cache-Control", "public, max-age=30, stale-while-revalidate=60");
  return ok(c, "Status page retrieved successfully", await publicPayload(c, page, range));
}
function validCalendarDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}
function dateAtZone(date: string, zone: string): number {
  const [year, month, day] = date.split("-").map(Number);
  const guess = Date.UTC(year!, month! - 1, day!);
  const offset = (at: number) => {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(at);
    const values = Object.fromEntries(parts.filter(part => part.type !== "literal").map(part => [part.type, Number(part.value)]));
    return Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day), Number(values.hour), Number(values.minute), Number(values.second)) - at;
  };
  let result = guess - offset(guess);
  result = guess - offset(result);
  return result;
}

export function registerStatusPageRoutes(app: any) {
  app.get("/api/v1/status-page/team", jwtMiddleware, async (c: AppContext) => {
    const result = await c.env.DB.prepare("SELECT * FROM status_pages WHERE team_id=? ORDER BY created_ms DESC").bind(c.get("user")!.teamId).all<Record<string, any>>();
    return ok(c, "Status pages retrieved successfully", await Promise.all(result.results.map(row => pageOutput(c, pageFromRow(row)))));
  });
  app.post("/api/v1/status-page", jwtMiddleware, admin, async (c: AppContext) => {
    const actor = c.get("user")!, { value, logo } = await parsePage(c), timestamp = nowIso();
    const page = { ...value, id: id(), userId: actor.id, teamId: actor.teamId, subMonitors: [], originalMonitors: [], createdAt: timestamp, updatedAt: timestamp } as Document;
    if (logo) Object.assign(page, await saveLogo(c, page.id, logo));
    try { await insertPage(c, page); }
    catch (error) { if (String((error as Error).message).includes("UNIQUE")) return fail(c, "Status page URL or custom domain is already in use", 409); throw error; }
    return ok(c, "Status page created successfully", await pageOutput(c, page), 201);
  });
  app.put("/api/v1/status-page/:id", jwtMiddleware, admin, async (c: AppContext) => {
    const actor = c.get("user")!, existing = await byId(c, param(c, "id"), actor.teamId);
    if (!existing) return fail(c, "Status page not found", 404);
    const { value, logo, removeLogo } = await parsePage(c, existing), page = { ...existing, ...value, updatedAt: nowIso() } as Document;
    if (logo) Object.assign(page, await saveLogo(c, page.id, logo));
    else if (removeLogo) { delete page.logoKey; delete page.logoContentType; if (existing.logoKey) await c.env.FILES.delete(existing.logoKey); }
    try { await updatePage(c, page); }
    catch (error) { if (String((error as Error).message).includes("UNIQUE")) return fail(c, "Status page URL or custom domain is already in use", 409); throw error; }
    return ok(c, "Status page updated successfully", await pageOutput(c, page));
  });
  app.get("/api/v1/status-page/resolve", async (c: AppContext) => {
    const range = c.req.query("range") || "latest";
    if (!RANGES.includes(range as any)) return fail(c, "Invalid status-page range");
    const domain = normalizeDomain(c.req.query("domain") || c.req.header("Host"));
    if (!domain) return fail(c, "Domain is required");
    const row = await c.env.DB.prepare("SELECT * FROM status_pages WHERE custom_domain=? AND json_extract(data,'$.isPublished')=1").bind(domain).first<Record<string, any>>();
    return row ? publicPage(c, pageFromRow(row), range, false) : fail(c, "Status page not found", 404);
  });
  app.get("/api/v1/status-page/:url/incidents/:monitorId", async (c: AppContext) => {
    const page = await byUrl(c, param(c, "url"));
    if (!page) return fail(c, "Status page not found", 404);
    const requester = await requesterTeam(c);
    if (!page.isPublished && requester !== page.teamId) return fail(c, "This status page is not published", 404);
    if (!page.monitors.includes(param(c, "monitorId"))) return fail(c, "Monitor is not on this status page", 404);
    const date = c.req.query("date") || "";
    if (!validCalendarDate(date)) return fail(c, "Date must use YYYY-MM-DD format and be a real calendar date");
    const start = dateAtZone(date, page.timezone || "Etc/UTC"), next = new Date(`${date}T00:00:00Z`); next.setUTCDate(next.getUTCDate() + 1);
    const end = dateAtZone(next.toISOString().slice(0, 10), page.timezone || "Etc/UTC");
    const incidents = (await new Store(c.env).docs("incidents", page.teamId, param(c, "monitorId"))).filter(item => Date.parse(item.startTime) < end && (!item.endTime || Date.parse(item.endTime) >= start))
      .map(item => ({ id: item.id, monitorId: item.monitorId, status: item.status, startTime: item.startTime, endTime: item.endTime, resolutionType: item.resolutionType, message: item.message ?? null, statusCode: item.statusCode ?? null, createdAt: item.createdAt }));
    return ok(c, "Incidents retrieved successfully", { incidents });
  });
  app.get("/api/v1/status-page/:url", async (c: AppContext) => {
    const range = c.req.query("range") || "latest";
    if (!RANGES.includes(range as any)) return fail(c, "Invalid status-page range");
    const page = await byUrl(c, param(c, "url"));
    if (!page) return fail(c, "Status page not found", 404);
    const requester = await requesterTeam(c);
    return publicPage(c, page, range, requester === page.teamId);
  });
  app.delete("/api/v1/status-page/:id", jwtMiddleware, admin, async (c: AppContext) => {
    const actor = c.get("user")!, page = await byId(c, param(c, "id"), actor.teamId);
    if (!page) return fail(c, "Status page not found", 404);
    await c.env.DB.prepare("DELETE FROM status_pages WHERE id=? AND team_id=?").bind(page.id, actor.teamId).run();
    if (page.logoKey) await c.env.FILES.delete(page.logoKey);
    return ok(c, "Status page deleted successfully");
  });
}
