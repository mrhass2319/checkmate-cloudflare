import { z } from "zod";
import { jwtMiddleware, roles } from "./auth";
import { Store } from "./db";
import type { AppContext } from "./env";
import type { Check, Monitor } from "./types";
import { MONITOR_TYPES, requiresProtocolProbe } from "./types";
import { asArray, body, bucketMs, clampInt, fail, HttpError, id, nowIso, numberParam, ok, param, rangeStart } from "./utils";
import { callProbe, probeNodeAvailable, resolveProbeNode } from "./probe-nodes";
import { encrypt } from "./crypto";
import { publicHostname } from "./public-network";
import { publicHttpsEndpoint } from "./public-lookup-http";
import { lookupDomainExpiry, RdapProviderError } from "./rdap";
import { inspectPublicCertificate } from "./certificate";
import demoMonitors from "./demoMonitors.json";

const admin = roles("admin", "superadmin");
const gamesFromNode = async (store: Store) => { try { return await callProbe(await resolveProbeNode(store), "games", {}); } catch { return {}; } };
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const monitorSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).optional(),
  type: z.enum(MONITOR_TYPES),
  executionLocation: z.enum(["worker", "node"]).default("worker"),
  probeNodeId: z.union([z.string().max(64), z.null()]).optional().transform(value => value || null),
  url: z.string().max(4096).default(""),
  method: z.enum(["GET", "HEAD"]).default("GET"),
  interval: z.number().min(60_000).max(31_536_000_000).default(60_000),
  isActive: z.boolean().default(true),
  statusWindowSize: z.number().int().min(1).max(20).default(5),
  statusWindowThreshold: z.number().min(1).max(100).default(60),
  ignoreTlsErrors: z.boolean().default(false),
  proxyMode: z.enum(["inherit", "none", "custom"]).default("inherit"),
  proxyId: z.string().max(128).optional().transform(value => value || undefined),
  useAdvancedMatching: z.boolean().default(false),
  jsonPath: z.string().max(1000).optional(),
  expectedValue: z.string().max(4000).optional(),
  matchMethod: z.enum(["equal", "include", "regex", ""]).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  notifications: z.array(z.string().max(128)).max(100).default([]),
  tags: z.array(z.string().max(128)).max(100).default([]),
  customUpCodes: z.array(z.number().int().min(100).max(999)).max(50).default([]),
  secret: z.string().max(32_000).optional(),
  heartbeatSlug: z.string().max(100).regex(slugPattern).optional(),
  cpuAlertThreshold: z.number().min(0).max(100).default(100),
  memoryAlertThreshold: z.number().min(0).max(100).default(100),
  diskAlertThreshold: z.number().min(0).max(100).default(100),
  tempAlertThreshold: z.number().min(0).max(1000).default(100),
  selectedDisks: z.array(z.string().max(255)).max(100).default([]),
  gameId: z.string().max(255).optional(),
  grpcServiceName: z.string().max(500).default(""),
  strategy: z.enum(["desktop", "mobile"]).default("desktop"),
  group: z.union([z.string().max(50), z.null()]).default(null),
  geoCheckEnabled: z.boolean().default(false),
  geoCheckLocations: z.array(z.enum(["NA", "SA", "EU", "AF", "AS", "OC"])).max(6).default([]),
  geoCheckInterval: z.number().min(300_000).max(31_536_000_000).default(300_000),
  dockerLogsEnabled: z.boolean().default(false),
  dockerAlertOnStopped: z.boolean().default(false),
  dockerAlertOnUnhealthy: z.boolean().default(false),
  dockerTlsCa: z.string().max(64_000).optional(),
  dockerTlsCert: z.string().max(64_000).optional(),
  dockerTlsKey: z.string().max(64_000).optional(),
  dnsServer: z.string().max(255).optional(),
  dnsRecordType: z.enum(["A", "AAAA", "CNAME", "MX", "TXT", "NS"]).optional(),
}).passthrough();

async function input(c: AppContext, existing?: Monitor): Promise<Partial<Monitor>> {
  const raw = await body(c, 12_582_912), merged = existing ? { ...existing, ...raw, type: existing.type } : raw;
  const parsed = monitorSchema.safeParse(merged);
  if (!parsed.success) throw new HttpError(400, "Invalid monitor configuration", parsed.error.issues.map(issue => ({ path: issue.path, message: issue.message })));
  const value: Record<string, any> = { ...raw, ...parsed.data };
  if (value.type !== "heartbeat" && !value.url) throw new HttpError(400, "URL is required");
  if (value.type === "heartbeat" && !value.heartbeatSlug) throw new HttpError(400, "A heartbeat slug is required");
  if (value.proxyMode === "custom" && !value.proxyId) throw new HttpError(400, "Select a proxy when proxy mode is custom");
  if (value.method === "HEAD" && (value.useAdvancedMatching || value.jsonPath)) throw new HttpError(400, "HEAD checks cannot inspect response bodies");
  if (value.matchMethod === "regex" && /\\[1-9]|\(\?=|\(\?!|\(\?<=|\(\?<!/.test(value.expectedValue || "")) throw new HttpError(400, "Backreferences and lookaround are not supported");
  if (value.type === "heartbeat") value.executionLocation = "worker";
  else if (requiresProtocolProbe(value.type, value.url, value.dnsServer?.trim()) || value.proxyMode === "custom" || value.ignoreTlsErrors) value.executionLocation = "node";
  if (value.executionLocation === "worker") value.probeNodeId = null;
  else if (value.probeNodeId && value.probeNodeId !== existing?.probeNodeId && !(await probeNodeAvailable(new Store(c.env), value.probeNodeId))) throw new HttpError(400, "Select an available private node");
  if (value.executionLocation === "worker" && value.matchMethod === "regex" && value.expectedValue?.length > 256) throw new HttpError(400, "Worker RE2 expressions are limited to 256 characters; use the private node for longer patterns");
  if (value.type === "ping" && value.executionLocation === "worker" && !c.env.GLOBALPING_TOKEN) throw new HttpError(400, "Configure GLOBALPING_TOKEN or select the private monitoring node");
  if (value.type === "dns") {
    const resolver = String(value.dnsServer || "").trim();
    value.dnsServer = resolver;
    if (value.executionLocation === "worker" && resolver) {
      try { publicHttpsEndpoint(resolver); } catch { throw new HttpError(400, "Enter a credential-free public HTTPS DNS resolver"); }
    } else if (value.executionLocation === "node" && !z.ipv4().safeParse(resolver).success && !z.ipv6().safeParse(resolver).success) {
      throw new HttpError(400, "Private node DNS checks require a resolver IP address");
    }
    if (["grpc", "docker"].includes(value.type) && value.executionLocation === "worker") {
      try { publicHttpsEndpoint(value.url); } catch { throw new HttpError(400, "Enter a credential-free public HTTPS endpoint"); }
      if (value.type === "docker" && !value.secret && !existing?.secret) throw new HttpError(400, "Authenticated Capture HTTPS requires a secret");
    }
  }
  if (value.type === "port" && (!value.port || (value.executionLocation === "worker" && value.port === 25))) throw new HttpError(400, "Set a TCP port; port 25 requires the private monitoring node");
  if (["ping", "port"].includes(value.type) && value.executionLocation === "worker") {
    try { publicHostname(value.url); } catch { throw new HttpError(400, "Enter a public hostname or IP address without a path"); }
  }
  if (value.secret && !value.secret.startsWith("v1.")) value.secret = await encrypt(c.env.ENCRYPTION_KEY, value.secret);
  if (value.dockerTlsKey && !value.dockerTlsKey.startsWith("v1.")) { value.dockerTlsKey = await encrypt(c.env.ENCRYPTION_KEY, value.dockerTlsKey); value.dockerTlsKeySet = true; }
  if (existing && !raw.dockerTlsKey) { value.dockerTlsKey = existing.dockerTlsKey; value.dockerTlsKeySet = existing.dockerTlsKeySet; }
  if (existing && !raw.secret) value.secret = existing.secret;
  delete value.id; delete value.teamId; delete value.userId; delete value.createdAt; delete value.updatedAt; delete value.recentChecks; delete value.status; delete value.statusWindow; delete value.lastEvaluatedAt;
  return value;
}

const summary = (monitors: Monitor[]) => ({
  totalMonitors: monitors.length,
  upMonitors: monitors.filter(m => m.status === "up").length,
  downMonitors: monitors.filter(m => m.status === "down").length,
  pausedMonitors: monitors.filter(m => !m.isActive || m.status === "paused").length,
  initializingMonitors: monitors.filter(m => m.status === "initializing").length,
  maintenanceMonitors: monitors.filter(m => m.status === "maintenance").length,
  breachedMonitors: monitors.filter(m => m.status === "breached").length,
});
function filtered(monitors: Monitor[], c: AppContext): Monitor[] {
  const types = asArray(c.req.queries("type") || c.req.query("type")).flat(), tags = asArray(c.req.queries("tags") || c.req.query("tags")).flat(), search = (c.req.query("filter") || "").toLowerCase();
  return monitors.filter(m => (!types.length || types.includes(m.type)) && (!tags.length || tags.some(tag => m.tags.includes(tag))) && (!search || `${m.name} ${m.url} ${m.description || ""}`.toLowerCase().includes(search)));
}
const statsFor = async (store: Store, monitor: Monitor) => {
  const stats = await store.getDoc("monitorStats", monitor.id, monitor.teamId, true);
  return stats || null;
};
const avg = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
function grouped(checks: Check[], range: string) {
  const size = bucketMs(range), groups = new Map<number, Check[]>();
  for (const check of checks) { const bucket = Math.floor(Date.parse(check.createdAt) / size) * size; groups.set(bucket, [...groups.get(bucket) || [], check]); }
  return [...groups.entries()].sort(([a], [b]) => a - b).map(([bucket, entries]) => ({ bucketDate: new Date(bucket).toISOString(), entries }));
}
async function details(store: Store, monitor: Monitor, range: string) {
  const checks = await store.allChecksInRange(monitor.teamId, monitor.id, rangeStart(range));
  const groups = grouped(checks, range), monitorStats = await statsFor(store, monitor);
  if (monitor.type === "pagespeed") return { monitorData: { monitor: store.publicMonitor(monitor), groupedChecks: groups.map(({ bucketDate, entries }) => ({ bucketDate, performance: avg(entries.map(e => e.performance || 0)), accessibility: avg(entries.map(e => e.accessibility || 0)), bestPractices: avg(entries.map(e => e.bestPractices || 0)), seo: avg(entries.map(e => e.seo || 0)) })) }, monitorStats };
  if (monitor.type === "hardware") return { monitor: store.publicMonitor(monitor), stats: {
    aggregateData: { totalChecks: checks.length }, upChecks: { totalChecks: checks.filter(e => e.status).length },
    checks: groups.map(({ bucketDate, entries }) => ({ bucketDate, avgCpuUsage: avg(entries.map(e => e.cpu?.usage_percent || 0)), avgMemoryUsage: avg(entries.map(e => e.memory?.usage_percent || 0)), avgTemperature: entries.at(-1)?.cpu?.temperature || [], disks: entries.at(-1)?.disk?.map(d => ({ name: d.device || d.mountpoint || "Disk", readSpeed: 0, writeSpeed: 0, totalBytes: d.total_bytes || 0, freeBytes: d.free_bytes || 0, usagePercent: d.usage_percent || 0 })) || [], net: entries.at(-1)?.net?.map(n => ({ name: n.name, bytesSentPerSecond: 0, deltaBytesRecv: 0, deltaPacketsSent: 0, deltaPacketsRecv: 0, deltaErrIn: 0, deltaErrOut: 0, deltaDropIn: 0, deltaDropOut: 0, deltaFifoIn: 0, deltaFifoOut: 0 })) || [] })) }, monitorStats };
  if (monitor.type === "docker") {
    const latest = checks.at(-1);
    return { monitor: store.publicMonitor(monitor), stats: { aggregateData: { totalChecks: checks.length }, upChecks: { totalChecks: checks.filter(e => e.status).length }, aggregate: groups.map(({ bucketDate, entries }) => ({ _id: bucketDate, avgResponseTime: avg(entries.map(e => e.responseTime)), upCount: entries.filter(e => e.status).length, totalCount: entries.length, avgRunning: avg(entries.map(e => e.containerSummary?.running || 0)), avgTotal: avg(entries.map(e => e.containerSummary?.total || 0)), avgUnhealthy: avg(entries.map(e => e.containerSummary?.unhealthy || 0)) })), latest: latest ? { containers: latest.containers || [], summary: latest.containerSummary, checkedAt: latest.createdAt } : null }, monitorStats };
  }
  return { monitorData: { monitor: store.publicMonitor(monitor), groupedChecks: groups.map(({ bucketDate, entries }) => ({ bucketDate, avgResponseTime: avg(entries.map(e => e.responseTime)), totalChecks: entries.length, avgDns: avg(entries.map(e => e.timings?.phases?.dns || 0)), avgTcp: avg(entries.map(e => e.timings?.phases?.tcp || 0)), avgTls: avg(entries.map(e => e.timings?.phases?.tls || 0)), avgRequest: avg(entries.map(e => e.timings?.phases?.request || 0)), avgFirstByte: avg(entries.map(e => e.timings?.phases?.firstByte || 0)), avgDownload: avg(entries.map(e => e.timings?.phases?.download || 0)) })), groupedUpChecks: groups.map(({ bucketDate, entries }) => { const up = entries.filter(e => e.status); return { bucketDate, avgResponseTime: avg(up.map(e => e.responseTime)), totalChecks: up.length }; }), groupedDownChecks: groups.map(({ bucketDate, entries }) => { const down = entries.filter(e => !e.status); return { bucketDate, avgResponseTime: avg(down.map(e => e.responseTime)), totalChecks: down.length }; }), groupedAvgResponseTime: avg(checks.map(e => e.responseTime)), groupedUptimePercentage: checks.length ? checks.filter(e => e.status).length / checks.length : 0 }, monitorStats };
}

export function registerMonitorRoutes(app: any) {
  for (const prefix of ["monitors", "checks", "geo-checks"]) {
    app.use(`/api/v1/${prefix}`, jwtMiddleware);
    app.use(`/api/v1/${prefix}/*`, jwtMiddleware);
  }

  app.get("/api/v1/monitors/team", async (c: AppContext) => { const store = new Store(c.env), monitors = filtered(await store.monitors(c.get("user")!.teamId), c); return ok(c, "Monitors retrieved successfully", monitors.map(m => store.publicMonitor(m))); });
  app.get("/api/v1/monitors/team/with-checks", async (c: AppContext) => {
    const store = new Store(c.env), all = await store.monitors(c.get("user")!.teamId), matches = filtered(all, c), page = numberParam(c.req.query("page"), 0, 0, 1_000_000), rows = numberParam(c.req.query("rowsPerPage"), numberParam(c.req.query("limit"), 25, 1, 100), 1, 100);
    const field = c.req.query("field"), order = c.req.query("order") === "asc" ? 1 : -1;
    if (field && ["name", "status", "type", "url", "uptimePercentage"].includes(field)) matches.sort((a: any, b: any) => String(a[field] ?? "").localeCompare(String(b[field] ?? ""), undefined, { numeric: true }) * order);
    const pageMonitors = matches.slice(page * rows, page * rows + rows).map(m => { const copy = store.publicMonitor(m); if (m.type === "hardware") copy.recentChecks = copy.recentChecks.slice(-1); return copy; });
    return ok(c, "Monitors retrieved successfully", { summary: summary(matches), count: matches.length, monitors: pageMonitors });
  });
  app.get("/api/v1/monitors/team/dashboard", async (c: AppContext) => {
    const store = new Store(c.env), monitors = await store.monitors(c.get("user")!.teamId), limit = numberParam(c.req.query("limit"), 5, 1, 100), order = c.req.query("order") === "asc" ? 1 : -1;
    const types = new Map<string, number>(); monitors.forEach(m => types.set(m.type, (types.get(m.type) || 0) + 1));
    const light = (m: Monitor) => ({ id: m.id, name: m.name, url: m.url, type: m.type, status: m.status, uptimePercentage: m.uptimePercentage, lastCheckTimestamp: m.recentChecks.at(-1) ? Date.parse(m.recentChecks.at(-1)!.createdAt) : undefined });
    const down = monitors.filter(m => m.status === "down").sort((a, b) => (Date.parse(b.recentChecks.at(-1)?.createdAt || b.updatedAt) - Date.parse(a.recentChecks.at(-1)?.createdAt || a.updatedAt)) * order).slice(0, limit).map(light);
    const uptime = [...monitors].sort((a, b) => ((b.uptimePercentage || 0) - (a.uptimePercentage || 0)) * order).slice(0, limit).map(light);
    return ok(c, "Dashboard retrieved successfully", { summary: summary(monitors), byType: [...types].map(([type, count]) => ({ type, count })), down, uptime });
  });

  for (const kind of ["uptime", "hardware", "pagespeed", "docker"]) app.get(`/api/v1/monitors/${kind}/details/:monitorId`, async (c: AppContext) => {
    const store = new Store(c.env), monitor = await store.monitor(param(c, "monitorId"), c.get("user")!.teamId, true);
    if (!monitor) return fail(c, "Monitor not found", 404);
    if ((kind === "hardware" && monitor.type !== "hardware") || (kind === "pagespeed" && monitor.type !== "pagespeed") || (kind === "docker" && monitor.type !== "docker")) return fail(c, `Monitor is not a ${kind} monitor`, 400);
    return ok(c, `${kind[0]!.toUpperCase() + kind.slice(1)} details retrieved successfully`, await details(store, monitor, c.req.query("dateRange") || "recent"));
  });

  app.get("/api/v1/monitors/docker/details/:monitorId/containers/:containerName", async (c: AppContext) => {
    const store = new Store(c.env), monitor = await store.monitor(param(c, "monitorId"), c.get("user")!.teamId, true);
    if (!monitor || monitor.type !== "docker") return fail(c, "Docker monitor not found", 404);
    const name = param(c, "containerName"), checks = (await store.allChecksInRange(monitor.teamId, monitor.id, rangeStart(c.req.query("dateRange")))).filter(check => check.containers?.some(container => container.name === name || container.container_name === name));
    const groups = grouped(checks, c.req.query("dateRange") || "recent"), latest = checks.at(-1), container = latest?.containers?.find(item => item.name === name || item.container_name === name);
    const aggregate = groups.map(({ bucketDate, entries }) => { const values = entries.map(e => e.containers?.find(item => item.name === name || item.container_name === name)).filter(Boolean); return { _id: bucketDate, avgCpuPct: avg(values.map(v => v!.cpuPercent ?? v!.cpu_percent ?? 0)), avgMemoryUsedBytes: avg(values.map(v => v!.memoryUsedBytes ?? v!.memory_usage ?? 0)), avgMemoryPct: avg(values.map(v => v!.memoryPercent ?? v!.memory_percent ?? 0)), minRestartCount: Math.min(...values.map(v => v!.restartCount ?? 0)), maxRestartCount: Math.max(...values.map(v => v!.restartCount ?? 0)) }; });
    let restartsInRange = 0, previous: number | null = null;
    for (const bucket of aggregate) { restartsInRange += Math.max(0, bucket.maxRestartCount - bucket.minRestartCount); if (previous !== null) { const delta = bucket.minRestartCount - previous; restartsInRange += delta >= 0 ? delta : bucket.minRestartCount + 1; } previous = bucket.maxRestartCount; }
    return ok(c, "Docker container retrieved successfully", { monitor: store.publicMonitor(monitor), stats: { aggregate, latest: container ? { container, checkedAt: latest!.createdAt } : null, restartsInRange } });
  });
  app.get("/api/v1/monitors/docker/details/:monitorId/containers/:containerName/logs", admin, async (c: AppContext) => {
    const monitor = await new Store(c.env).monitor(param(c, "monitorId"), c.get("user")!.teamId);
    if (!monitor || monitor.type !== "docker") return fail(c, "Docker monitor not found", 404);
    const limit = numberParam(c.req.query("limit"), 20, 1, 50), before = Date.parse(c.req.query("before") || ""), after = Date.parse(c.req.query("after") || "");
    if (Number.isFinite(before) && Number.isFinite(after)) return fail(c, "Specify either before or after, not both");
    let query = "SELECT * FROM docker_logs WHERE monitor_id=? AND team_id=? AND container_name=?", params: any[] = [monitor.id, monitor.teamId, param(c, "containerName")];
    if (Number.isFinite(before)) { query += " AND checked_ms<?"; params.push(before); }
    if (Number.isFinite(after)) { query += " AND checked_ms>?"; params.push(after); }
    query += ` ORDER BY checked_ms ${Number.isFinite(after) ? "ASC" : "DESC"} LIMIT ?`; params.push(limit);
    const result = await c.env.DB.prepare(query).bind(...params).all<Record<string, any>>(), logs = [];
    for (const row of result.results) { const object = await c.env.FILES.get(row.r2_key); logs.push({ id: row.id, metadata: { monitorId: row.monitor_id, teamId: row.team_id, containerName: row.container_name }, logs: object ? await object.json() : [], checkedAt: row.checked_at, createdAt: row.checked_at, updatedAt: row.checked_at }); }
    return ok(c, "Docker container logs retrieved successfully", { logs, nextCursor: !Number.isFinite(after) && logs.length === limit ? result.results.at(-1)?.checked_at : null });
  });

  app.get("/api/v1/monitors/:monitorId/geo-checks", async (c: AppContext) => {
    const store = new Store(c.env), teamId = c.get("user")!.teamId, monitorId = param(c, "monitorId"), start = rangeStart(c.req.query("dateRange")), continents = asArray(c.req.queries("continent") || c.req.query("continent")).flat();
    const docs = (await store.docs("geoChecks", teamId, monitorId)).filter(doc => Date.parse(doc.createdAt) >= start), groups = new Map<string, any[]>();
    for (const doc of docs) for (const result of doc.results || []) { if (continents.length && !continents.includes(result.location.continent)) continue; const bucket = new Date(Math.floor(Date.parse(doc.createdAt) / bucketMs(c.req.query("dateRange"))) * bucketMs(c.req.query("dateRange"))).toISOString(), key = `${bucket}:${result.location.continent}`; groups.set(key, [...groups.get(key) || [], result]); }
    const groupedGeoChecks = [...groups].map(([key, values]) => { const [bucketDate, continent] = key.split(":"); return { bucketDate, continent, avgResponseTime: avg(values.map(v => v.timings.total || 0)), totalChecks: values.length, uptimePercentage: values.filter(v => v.status).length / values.length }; });
    return ok(c, "Geo checks retrieved successfully", { groupedGeoChecks });
  });
  app.get("/api/v1/geo-checks/:monitorId", async (c: AppContext) => {
    const store = new Store(c.env), teamId = c.get("user")!.teamId, docs = await store.docs("geoChecks", teamId, param(c, "monitorId")), start = rangeStart(c.req.query("dateRange")), page = numberParam(c.req.query("page"), 0), rows = numberParam(c.req.query("rowsPerPage"), 25, 1, 100), continents = asArray(c.req.queries("continent") || c.req.query("continent")).flat();
    const flat = docs.filter(doc => Date.parse(doc.createdAt) >= start).flatMap(doc => (doc.results || []).filter((r: any) => !continents.length || continents.includes(r.location.continent)).map((result: any) => ({ id: `${doc.id}-${result.location.city}`, monitorId: doc.monitorId, teamId, type: doc.metadata.type, ...result, createdAt: doc.createdAt, updatedAt: doc.updatedAt })));
    return ok(c, "Geo checks retrieved successfully", { geoChecksCount: flat.length, geoChecks: flat.slice(page * rows, page * rows + rows) });
  });

  app.get("/api/v1/monitors/certificate/:monitorId", async (c: AppContext) => {
    const monitor = await new Store(c.env).monitor(param(c, "monitorId"), c.get("user")!.teamId);
    if (!monitor) return fail(c, "Monitor not found", 404);
    if (c.env.CERTIFICATE_BROWSER && monitor.executionLocation === "worker" && !monitor.ignoreTlsErrors) {
      try {
        const certificateDate = await inspectPublicCertificate(c.env.CERTIFICATE_BROWSER, c.env.CLIENT_HOST, monitor.url);
        return ok(c, "Public edge certificate lookup completed", { certificateDate });
      } catch {
        return fail(c, "Public certificate inspection unavailable (check the HTTPS target and Browser Run quota)", 502);
      }
    }
    const store = new Store(c.env);
    if (!(await probeNodeAvailable(store, monitor.probeNodeId))) return fail(c, "Certificate inspection requires Browser Run or the private node", 503);
    const data = await callProbe(await resolveProbeNode(store, monitor.probeNodeId), "certificate", { monitor: { url: monitor.url } });
    return ok(c, "SSL certificate lookup completed", { certificateDate: data?.validTo ? new Date(data.validTo).toISOString() : null });
  });
  app.get("/api/v1/monitors/domain/:monitorId", async (c: AppContext) => {
    const monitor = await new Store(c.env).monitor(param(c, "monitorId"), c.get("user")!.teamId);
    if (!monitor) return fail(c, "Monitor not found", 404);
    const store = new Store(c.env), nodeAvailable = await probeNodeAvailable(store, monitor.probeNodeId);
    if (monitor.executionLocation === "worker") {
      try {
        const expiry = await lookupDomainExpiry(monitor.url);
        if (expiry.expiryDate || !expiry.domain || !nodeAvailable) return ok(c, "RDAP lookup completed", expiry);
      } catch (error) {
        if (!(error instanceof RdapProviderError)) throw error;
        if (!nodeAvailable) return fail(c, error.message, 502);
        console.warn(JSON.stringify({ event: "rdap_unavailable_using_probe", monitorId: monitor.id }));
      }
    }
    if (!nodeAvailable) return fail(c, "Domain inspection for a node-run monitor requires the private node", 503);
    const data = await callProbe(await resolveProbeNode(store, monitor.probeNodeId), "domain", { monitor: { url: monitor.url } });
    return ok(c, "Domain expiry lookup completed", { domain: data?.domain || null, expiryDate: data?.expiryDate ? new Date(data.expiryDate).toISOString() : null });
  });
  app.get("/api/v1/monitors/games", async (c: AppContext) => ok(c, "Supported games retrieved successfully", await gamesFromNode(new Store(c.env))));
  app.get("/api/v1/monitors/export/json", admin, async (c: AppContext) => { const store = new Store(c.env), monitors = (await store.monitors(c.get("user")!.teamId)).map(m => ({ ...store.publicMonitor(m), recentChecks: [] })); if (!monitors.length) return fail(c, "There are no monitors to export", 400); return ok(c, "Monitors exported successfully", monitors); });
  app.post("/api/v1/monitors/import/json", admin, async (c: AppContext) => { const actor = c.get("user")!, input = await body(c, 10_485_760); if (!Array.isArray(input.monitors) || !input.monitors.length || input.monitors.length > 1000) return fail(c, "Between 1 and 1000 monitors are required"); const store = new Store(c.env), created = []; for (const item of input.monitors) { const value = { ...item, id: undefined, secret: item.secret ? await encrypt(c.env.ENCRYPTION_KEY, item.secret) : undefined }; created.push(await store.createMonitor(value, actor.teamId, actor.id)); } return ok(c, `Successfully imported ${created.length} monitor(s)`, { imported: created.length, errors: [] }); });
  app.post("/api/v1/monitors/demo", admin, async (c: AppContext) => { const actor = c.get("user")!, store = new Store(c.env), created = []; for (const item of demoMonitors) created.push(await store.createMonitor({ name: item.name, description: item.name, type: "http", url: item.url, interval: 60_000 }, actor.teamId, actor.id)); return ok(c, "Demo monitors added successfully", created.length); });

  app.post("/api/v1/monitors", admin, async (c: AppContext) => { const actor = c.get("user")!, store = new Store(c.env), value = await input(c); try { const monitor = await store.createMonitor(value, actor.teamId, actor.id); return ok(c, "Monitor created successfully", monitor); } catch (error: any) { if (String(error?.message).includes("UNIQUE")) return fail(c, "Heartbeat slug is already in use", 409); throw error; } });
  app.get("/api/v1/monitors/:monitorId", async (c: AppContext) => { const monitor = await new Store(c.env).monitor(param(c, "monitorId"), c.get("user")!.teamId); return monitor ? ok(c, "Monitor retrieved successfully", monitor) : fail(c, "Monitor not found", 404); });
  app.patch("/api/v1/monitors/:monitorId", admin, async (c: AppContext) => { const actor = c.get("user")!, store = new Store(c.env), existing = await store.monitor(param(c, "monitorId"), actor.teamId, true); if (!existing) return fail(c, "Monitor not found", 404); const value = await input(c, existing), monitor = await store.updateMonitor(existing.id, actor.teamId, value); return ok(c, "Monitor edited successfully", store.publicMonitor(monitor!)); });
  app.delete("/api/v1/monitors/:monitorId", admin, async (c: AppContext) => { const store = new Store(c.env), monitor = await store.deleteMonitor(param(c, "monitorId"), c.get("user")!.teamId); return monitor ? ok(c, "Monitor deleted successfully", store.publicMonitor(monitor)) : fail(c, "Monitor not found", 404); });
  app.delete("/api/v1/monitors", roles("superadmin"), async (c: AppContext) => { const store = new Store(c.env), monitors = await store.monitors(c.get("user")!.teamId); for (const monitor of monitors) await store.deleteMonitor(monitor.id, monitor.teamId); return ok(c, `Deleted ${monitors.length} monitors`); });
  app.post("/api/v1/monitors/pause/:monitorId", admin, async (c: AppContext) => { const store = new Store(c.env), existing = await store.monitor(param(c, "monitorId"), c.get("user")!.teamId, true); if (!existing) return fail(c, "Monitor not found", 404); const active = !existing.isActive, monitor = await store.updateMonitor(existing.id, existing.teamId, { isActive: active, status: active ? "initializing" : "paused", nextCheckAt: active ? Date.now() : Number.MAX_SAFE_INTEGER }); return ok(c, active ? "Monitor resumed successfully" : "Monitor paused successfully", store.publicMonitor(monitor!)); });
  app.post("/api/v1/monitors/bulk/pause", admin, async (c: AppContext) => { const actor = c.get("user")!, input = await body(c); if (!Array.isArray(input.monitorIds) || !input.monitorIds.length || input.monitorIds.length > 100 || typeof input.pause !== "boolean") return fail(c, "1–100 monitor IDs and a pause boolean are required"); const store = new Store(c.env), monitors = []; for (const monitorId of input.monitorIds) { const existing = await store.monitor(monitorId, actor.teamId, true); if (existing) { const monitor = await store.updateMonitor(monitorId, actor.teamId, { isActive: !input.pause, status: input.pause ? "paused" : "initializing" }); monitors.push(store.publicMonitor(monitor!)); } } return ok(c, `${monitors.length} monitor(s) ${input.pause ? "paused" : "resumed"} successfully`, { monitors, failedCount: 0 }); });
  app.patch("/api/v1/monitors/notifications", admin, async (c: AppContext) => { const actor = c.get("user")!, input = await body(c); if (!Array.isArray(input.monitorIds) || !Array.isArray(input.notificationIds) || !["add", "remove", "set"].includes(input.action)) return fail(c, "Invalid bulk notification update"); const store = new Store(c.env), valid = new Set((await store.docs("notifications", actor.teamId)).map(n => n.id)); if (input.notificationIds.some((nid: string) => !valid.has(nid))) return fail(c, "A notification does not belong to this team", 400); let modifiedCount = 0; for (const mid of input.monitorIds) { const monitor = await store.monitor(mid, actor.teamId, true); if (!monitor) continue; const current = new Set(monitor.notifications); if (input.action === "set") monitor.notifications = [...input.notificationIds]; else { for (const nid of input.notificationIds) input.action === "add" ? current.add(nid) : current.delete(nid); monitor.notifications = [...current]; } await store.updateMonitor(mid, actor.teamId, { notifications: monitor.notifications }); modifiedCount++; } return ok(c, `Notifications updated successfully on ${modifiedCount} monitor(s)`, { modifiedCount }); });

  app.get("/api/v1/checks/team/summary", async (c: AppContext) => { const teamId = c.get("user")!.teamId, start = rangeStart(c.req.query("dateRange") || "hour"), monitorId = c.req.query("monitorId"); const where = monitorId ? "team_id=? AND monitor_id=? AND created_ms>=?" : "team_id=? AND created_ms>=?", params = monitorId ? [teamId, monitorId, start] : [teamId, start]; const row = await c.env.DB.prepare(`SELECT COUNT(*) AS totalChecks,SUM(CASE WHEN status=0 THEN 1 ELSE 0 END) AS downChecks,SUM(CASE WHEN json_extract(data,'$.egressStatus')='degraded' THEN 1 ELSE 0 END) AS degradedChecks FROM checks WHERE ${where}`).bind(...params).first(); return ok(c, "Checks summary retrieved successfully", { totalChecks: Number(row?.totalChecks || 0), downChecks: Number(row?.downChecks || 0), degradedChecks: Number(row?.degradedChecks || 0) }); });
  const listChecks = async (c: AppContext, monitorId?: string) => { const store = new Store(c.env), teamId = c.get("user")!.teamId, page = numberParam(c.req.query("page"), 0), rows = numberParam(c.req.query("rowsPerPage"), 25, 1, 100), sortOrder = c.req.query("sortOrder") === "asc" ? "asc" : "desc", filter = (c.req.query("filter") || "").toLowerCase(); if (monitorId && !await store.monitor(monitorId, teamId)) return fail(c, "Monitor not found", 404); if (filter) { const checks = (await store.allChecksInRange(teamId, monitorId, rangeStart(c.req.query("dateRange")))).filter(check => `${check.message} ${check.statusCode}`.toLowerCase().includes(filter)); return ok(c, "Checks retrieved successfully", { checksCount: checks.length, checks: checks.slice(page * rows, page * rows + rows) }); } const result = await store.checks(teamId, monitorId, rangeStart(c.req.query("dateRange")), rows, page * rows, sortOrder, c.req.query("status")); return ok(c, monitorId ? "Checks retrieved successfully" : "Team checks retrieved successfully", { checksCount: result.count, checks: result.checks }); };
  app.get("/api/v1/checks/team", async (c: AppContext) => listChecks(c));
  app.get("/api/v1/checks/:monitorId", async (c: AppContext) => listChecks(c, param(c, "monitorId")));
  app.delete("/api/v1/checks/team", admin, async (c: AppContext) => { const result = await c.env.DB.prepare("DELETE FROM checks WHERE team_id=?").bind(c.get("user")!.teamId).run(); return ok(c, "Checks deleted successfully", { deletedCount: result.meta.changes || 0 }); });
  app.delete("/api/v1/checks/:monitorId", admin, async (c: AppContext) => { const result = await c.env.DB.prepare("DELETE FROM checks WHERE team_id=? AND monitor_id=?").bind(c.get("user")!.teamId, param(c, "monitorId")).run(); return ok(c, "Checks deleted successfully", { deletedCount: result.meta.changes || 0 }); });
}
