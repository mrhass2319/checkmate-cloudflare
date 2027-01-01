import jmespath from "jmespath";
import { RE2JS } from "re2js";
import { Store } from "./db";
import type { Env } from "./env";
import { requiresProtocolProbe, type Check, type Monitor } from "./types";
import { decrypt } from "./crypto";
import { callProbe, resolveProbeNode } from "./probe-nodes";
import { clampInt, id, nowIso, validateTargetUrl } from "./utils";
import { checkPublicPort, MeasurementUnavailable, measurePublicPing } from "./public-network";
import { checkPublicDns } from "./public-dns";
import { checkGrpcWeb } from "./grpc-web";
import { publicHttpsEndpoint, readLookupBody } from "./public-lookup-http";
import { normalizeCaptureDocker } from "./capture-docker";

export type ProbeResult = {
  status: boolean;
  statusCode?: number;
  code?: number;
  message?: string;
  responseTime?: number;
  timings?: Record<string, any>;
  payload?: any;
  peerResponded?: boolean;
};


async function resolveSecrets(store: Store, monitor: Monitor): Promise<Monitor> {
  const resolved = { ...monitor };
  if (resolved.secret?.startsWith("v1.")) resolved.secret = await decrypt(store.env.ENCRYPTION_KEY, resolved.secret);
  if (resolved.dockerTlsKey?.startsWith("v1.")) resolved.dockerTlsKey = await decrypt(store.env.ENCRYPTION_KEY, resolved.dockerTlsKey);
  return resolved;
}

async function resolveProxy(store: Store, monitor: Monitor, settings: Record<string, any>) {
  let proxyId = monitor.proxyMode === "custom" ? monitor.proxyId : monitor.proxyMode === "inherit" && settings.globalProxyEnabled ? settings.globalProxyId : undefined;
  if (!proxyId) return undefined;
  const proxy = await store.getDoc("proxies", proxyId, monitor.teamId, true);
  if (!proxy) throw new Error("The selected proxy no longer exists");
  if (proxy.password?.startsWith("v1.")) proxy.password = await decrypt(store.env.ENCRYPTION_KEY, proxy.password);
  return proxy;
}

const readLimited = async (response: Response, maxBytes = 2_097_152) => new TextDecoder().decode(await readLookupBody(response, maxBytes));

const isUpCode = (code: number, custom: number[]) => custom.includes(code) || (code >= 200 && code < 300);

export function matches(monitor: Monitor, payload: any, raw: string): { ok: boolean; message?: string } {
  if (!monitor.useAdvancedMatching && !monitor.jsonPath && !monitor.expectedValue) return { ok: true };
  let extracted = payload;
  if (monitor.jsonPath) {
    try { extracted = jmespath.search(payload, monitor.jsonPath); } catch { return { ok: false, message: "Invalid JSON path" }; }
  }
  if (!monitor.matchMethod || monitor.expectedValue === undefined) return { ok: true };
  const actual = !monitor.jsonPath && monitor.matchMethod === "regex" ? raw : typeof extracted === "string" ? extracted : JSON.stringify(extracted) ?? "";
  const expected = monitor.expectedValue;
  if (monitor.matchMethod === "equal") return { ok: actual === expected, message: actual === expected ? undefined : "Response value did not equal the expected value" };
  if (monitor.matchMethod === "include") return { ok: actual.includes(expected), message: actual.includes(expected) ? undefined : "Response did not include the expected value" };
  if (monitor.matchMethod === "regex") {
    if (expected.length > 256 || actual.length > 16_384) return { ok: false, message: "Worker regex limit exceeded (256 pattern and 16384 input characters)" };
    try {
      const ok = RE2JS.compile(expected).test(actual);
      return ok ? { ok } : { ok, message: "Response did not match the RE2 expression" };
    } catch { return { ok: false, message: "Invalid RE2 expression" }; }
  }
  return { ok: false, message: "Unknown response match method" };
}

async function nativeHttp(monitor: Monitor, options?: { redirect?: RequestRedirect; maxBytes?: number }): Promise<ProbeResult> {
  const started = Date.now();
  try {
    const url = validateTargetUrl(monitor.url);
    const response = await fetch(url, {
      method: monitor.method,
      headers: { "User-Agent": "Checkmate/3.13.1", Accept: "*/*", ...(monitor.secret ? { Authorization: `Bearer ${monitor.secret}` } : {}) },
      redirect: options?.redirect ?? "follow",
      signal: AbortSignal.timeout(30_000),
    });
    const raw = monitor.method === "HEAD" ? "" : await readLimited(response, options?.maxBytes ?? (monitor.matchMethod === "regex" ? 16_384 : undefined));
    const contentType = response.headers.get("content-type") || "";
    let payload: any = raw;
    if (/json|\+json/i.test(contentType) && raw) { try { payload = JSON.parse(raw); } catch { /* retain text */ } }
    const matched = matches(monitor, payload, raw);
    const status = isUpCode(response.status, monitor.customUpCodes || []) && matched.ok;
    return { status, code: response.status, message: matched.ok ? response.statusText || "OK" : matched.message, responseTime: Date.now() - started, timings: { start: 0, end: Date.now() - started, phases: { total: Date.now() - started } }, payload, peerResponded: true };
  } catch (error) {
    return { status: false, code: 5000, message: error instanceof Error ? error.message : String(error), responseTime: Date.now() - started, peerResponded: false };
  }
}

async function nativeHardware(monitor: Monitor): Promise<ProbeResult> {
  const result = await nativeHttp({ ...monitor, useAdvancedMatching: false, jsonPath: undefined, expectedValue: undefined });
  if (result.payload?.data) result.payload = { ...result.payload, ...result.payload.data };
  return result;
}

async function nativeCaptureDocker(monitor: Monitor): Promise<ProbeResult> {
  if (!monitor.secret) throw new Error("Authenticated Capture HTTPS requires a secret");
  const url = publicHttpsEndpoint(monitor.url);
  url.searchParams.set("all", "true");
  const result = await nativeHttp({ ...monitor, url: url.href, method: "GET", customUpCodes: [], useAdvancedMatching: false, jsonPath: undefined, expectedValue: undefined }, { redirect: "error", maxBytes: 65_536 });
  if (!result.status) return result;
  try { return { ...result, payload: normalizeCaptureDocker(result.payload) }; }
  catch (error) {
    return { ...result, status: false, code: 5000, payload: undefined, message: error instanceof Error ? error.message : "Invalid Capture Docker metrics" };
  }
}

async function nativePageSpeed(monitor: Monitor, apiKey?: string): Promise<ProbeResult> {
  const url = new URL("https://pagespeedonline.googleapis.com/pagespeedonline/v5/runPagespeed");
  url.searchParams.set("url", monitor.url);
  url.searchParams.set("strategy", monitor.strategy || "desktop");
  for (const category of ["seo", "accessibility", "best-practices", "performance"]) url.searchParams.append("category", category);
  if (apiKey) url.searchParams.set("key", apiKey);
  const started = Date.now();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000), headers: { "User-Agent": "Checkmate/3.13.1" } });
    const payload: any = await response.json();
    return { status: response.ok && Boolean(payload.lighthouseResult), code: response.status, message: response.ok ? "OK" : payload?.error?.message || response.statusText, responseTime: Date.now() - started, payload, peerResponded: true };
  } catch (error) { return { status: false, code: 5000, message: error instanceof Error ? error.message : String(error), responseTime: Date.now() - started, peerResponded: false }; }
}

async function nativeWebSocket(monitor: Monitor): Promise<ProbeResult> {
  const started = Date.now();
  try {
    const url = validateTargetUrl(monitor.url.replace(/^ws:/, "http:").replace(/^wss:/, "https:"));
    const response = await fetch(url, { headers: { Upgrade: "websocket", ...(monitor.secret ? { Authorization: `Bearer ${monitor.secret}` } : {}) }, signal: AbortSignal.timeout(15_000) });
    if (response.status !== 101) return { status: false, code: response.status, message: `WebSocket upgrade failed: ${response.status}`, responseTime: Date.now() - started, peerResponded: true };
    response.webSocket?.accept();
    response.webSocket?.close(1000, "Check complete");
    return { status: true, code: 101, message: "Connected", responseTime: Date.now() - started, payload: { connected: true }, peerResponded: true };
  } catch (error) { return { status: false, code: 5000, message: error instanceof Error ? error.message : String(error), responseTime: Date.now() - started, peerResponded: false }; }
}

export async function executeCheck(store: Store, source: Monitor): Promise<Check> {
  const settings = await store.settings(true), monitor = await resolveSecrets(store, source);
  const proxy = await resolveProxy(store, monitor, settings);
  let result: ProbeResult;
  const nodeRequired = proxy || monitor.ignoreTlsErrors || requiresProtocolProbe(monitor.type, monitor.url, monitor.dnsServer);
  const executionLocation = monitor.executionLocation === "node" || nodeRequired ? "node" : "worker";
  const configuredKey = settings.pagespeedApiKey?.startsWith("v1.") ? await decrypt(store.env.ENCRYPTION_KEY, settings.pagespeedApiKey) : settings.pagespeedApiKey || store.env.PAGESPEED_API_KEY;
  if (executionLocation === "node") {
    result = await callProbe(await resolveProbeNode(store, monitor.probeNodeId, "node-run monitors"), "check", { monitor, proxy, ...(monitor.type === "pagespeed" && configuredKey ? { pagespeedApiKey: configuredKey } : {}) });
    if (monitor.type === "hardware" && result.payload?.data) result.payload = { ...result.payload, ...result.payload.data };
  } else if (monitor.type === "port") {
    result = await checkPublicPort(monitor.url, monitor.port);
  } else if (monitor.type === "ping") {
    if (!store.env.GLOBALPING_TOKEN) throw new MeasurementUnavailable("Globalping is not configured");
    result = await measurePublicPing(monitor.url, store.env.GLOBALPING_TOKEN);
  } else if (monitor.type === "dns") {
    result = await checkPublicDns(monitor, monitor.dnsServer || undefined);
  } else if (monitor.type === "grpc") {
    result = await checkGrpcWeb(monitor.url, monitor.port, monitor.grpcServiceName);
  } else if (monitor.type === "docker") {
    result = await nativeCaptureDocker(monitor);
  } else if (monitor.type === "pagespeed") {
    result = await nativePageSpeed(monitor, configuredKey);
  } else if (monitor.type === "hardware") result = await nativeHardware(monitor);
  else if (monitor.type === "websocket") result = await nativeWebSocket(monitor);
  else result = await nativeHttp(monitor);

  const payload = result.payload;
  const timestamp = nowIso();
  const check: Check = {
    id: id(), metadata: { monitorId: monitor.id, teamId: monitor.teamId, type: monitor.type },
    status: Boolean(result.status), responseTime: Number(result.responseTime || 0), timings: result.timings, executionLocation,
    statusCode: Number(result.statusCode ?? result.code ?? (result.status ? 200 : 5000)), message: String(result.message || (result.status ? "Success" : "Check failed")).slice(0, 4000), createdAt: timestamp, updatedAt: timestamp,
  };
  if (monitor.type === "hardware" && payload) {
    for (const key of ["cpu", "memory", "disk", "host", "net", "capture", "errors"]) if (payload[key] !== undefined) (check as any)[key] = payload[key];
  }
  if (monitor.type === "docker" && payload) {
    check.containers = payload.containers || [];
    check.containerSummary = payload.summary || payload.containerSummary;
    (check as any).dockerLogs = payload.logs;
  }
  if (monitor.type === "pagespeed" && payload?.lighthouseResult) {
    const categories = payload.lighthouseResult.categories || {}, audits = payload.lighthouseResult.audits || {};
    check.accessibility = Number(categories.accessibility?.score || 0);
    check.bestPractices = Number(categories["best-practices"]?.score || 0);
    check.seo = Number(categories.seo?.score || 0);
    check.performance = Number(categories.performance?.score || 0);
    check.audits = { cls: audits["cumulative-layout-shift"], si: audits["speed-index"], fcp: audits["first-contentful-paint"], lcp: audits["largest-contentful-paint"], tbt: audits["total-blocking-time"] };
  }
  if (!check.status && check.statusCode >= 5000 && settings.egressCheckEnabled && monitor.type !== "heartbeat") {
    const targets = (settings.egressCheckTargets || []).slice(0, 2);
    let reachable = false;
    for (const target of targets) {
      try { const response = await fetch(target, { method: "HEAD", signal: AbortSignal.timeout(4000) }); reachable ||= response.status < 500; if (reachable) break; } catch { /* try next */ }
    }
    check.egressStatus = reachable ? "ok" : "degraded";
  }
  return check;
}

export const snapshot = (check: Check): Check => ({
  id: check.id, status: check.status, responseTime: check.responseTime, statusCode: check.statusCode, message: check.message, createdAt: check.createdAt, updatedAt: check.updatedAt,
  metadata: check.metadata,
  ...(check.executionLocation ? { executionLocation: check.executionLocation } : {}),
  ...(check.cpu ? { cpu: { physical_core: check.cpu.physical_core, logical_core: check.cpu.logical_core, frequency: check.cpu.frequency, current_frequency: check.cpu.current_frequency, temperature: check.cpu.temperature, usage_percent: check.cpu.usage_percent } } : {}),
  ...(check.memory ? { memory: { total_bytes: check.memory.total_bytes, used_bytes: check.memory.used_bytes, usage_percent: check.memory.usage_percent } } : {}),
  ...(check.disk ? { disk: check.disk.filter(Boolean).map(d => ({ device: d.device, total_bytes: d.total_bytes, used_bytes: d.used_bytes, usage_percent: d.usage_percent })) } : {}),
  ...(check.host ? { host: { os: check.host.os, platform: check.host.platform, pretty_name: check.host.pretty_name } } : {}),
  ...(check.containerSummary ? { containerSummary: { total: check.containerSummary.total, running: check.containerSummary.running, stopped: check.containerSummary.stopped, unhealthy: check.containerSummary.unhealthy } } : {}),
  ...(check.accessibility !== undefined ? { accessibility: check.accessibility, bestPractices: check.bestPractices, seo: check.seo, performance: check.performance, audits: check.audits } : {}),
});

export function maintenanceActive(window: Record<string, any>, date: Date): boolean {
  if (!window.active) return false;
  const start = Date.parse(window.start), end = Date.parse(window.end), now = date.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return false;
  if (!window.repeat || window.repeat === 0) return now >= start && now <= end;
  const unitMs: Record<string, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 604_800_000 };
  const repeatMs = Number(window.repeat) * (unitMs[window.durationUnit] || 0);
  if (!repeatMs) return now >= start && now <= end;
  if (now < start) return false;
  const elapsed = (now - start) % repeatMs;
  return elapsed <= end - start;
}

async function updateStats(store: Store, monitor: Monitor, check: Check) {
  const current = await store.getDoc("monitorStats", monitor.id, monitor.teamId, true);
  const totalChecks = Number(current?.totalChecks || 0) + 1, totalUpChecks = Number(current?.totalUpChecks || 0) + (check.status ? 1 : 0);
  const totalDownChecks = totalChecks - totalUpChecks, avgResponseTime = ((Number(current?.avgResponseTime || 0) * Number(current?.totalChecks || 0)) + check.responseTime) / totalChecks;
  await store.putDoc("monitorStats", {
    id: monitor.id, monitorId: monitor.id, avgResponseTime, maxResponseTime: Math.max(Number(current?.maxResponseTime || 0), check.responseTime), totalChecks, totalUpChecks, totalDownChecks,
    uptimePercentage: totalUpChecks / totalChecks, lastCheckTimestamp: Date.parse(check.createdAt), lastResponseTime: check.responseTime,
    ...(!check.status ? { timeOfLastFailure: Date.parse(check.createdAt) } : {}),
  }, monitor.teamId, monitor.id);
}

async function transition(store: Store, monitor: Monitor, previousStatus: string, check: Check, breaches?: Record<string, boolean>) {
  const { sendMonitorNotification } = await import("./notifications");
  const { enqueueStatusPageEvent } = await import("./subscribers");
  const announce = (event: "down" | "up") => enqueueStatusPageEvent(store, monitor.teamId, [monitor.id], "status", { monitorId: monitor.id, monitorName: monitor.name, event, at: check.createdAt });
  if (monitor.status === "down" && previousStatus !== "down") {
    await store.putDoc("incidents", { monitorId: monitor.id, startTime: check.createdAt, endTime: null, status: false, message: check.message, statusCode: check.statusCode, resolutionType: null, resolvedBy: null, resolvedByEmail: null, comment: null }, monitor.teamId, monitor.id);
    await sendMonitorNotification(store, monitor, check, "down");
    await announce("down");
  } else if (monitor.status === "up" && previousStatus === "down") {
    const incidents = await store.docs("incidents", monitor.teamId, monitor.id);
    for (const incident of incidents.filter(item => !item.status)) await store.putDoc("incidents", { ...incident, status: true, endTime: check.createdAt, resolutionType: "automatic" }, monitor.teamId, monitor.id);
    await sendMonitorNotification(store, monitor, check, "up");
    await announce("up");
  } else if (monitor.status === "breached" && previousStatus !== "breached") await sendMonitorNotification(store, monitor, check, "breached", breaches);
  else if (monitor.status === "up" && previousStatus === "breached") await sendMonitorNotification(store, monitor, check, "resolved");
}

async function storeDockerLogs(store: Store, check: Check) {
  const logs = (check as any).dockerLogs;
  delete (check as any).dockerLogs;
  if (!Array.isArray(logs)) return;
  for (const entry of logs.slice(0, 500)) {
    const containerName = String(entry.containerName || entry.name || "unknown").slice(0, 255), logId = id(), key = `docker/${check.metadata.monitorId}/${logId}.json`;
    await store.env.FILES.put(key, JSON.stringify(entry.logs || entry.lines || []), { httpMetadata: { contentType: "application/json" } });
    await store.env.DB.prepare("INSERT INTO docker_logs(id,monitor_id,team_id,container_name,checked_ms,checked_at,r2_key) VALUES(?,?,?,?,?,?,?)")
      .bind(logId, check.metadata.monitorId, check.metadata.teamId, containerName, Date.parse(check.createdAt), check.createdAt, key).run();
  }
}

export async function recordCheck(store: Store, source: Monitor, check: Check): Promise<Monitor> {
  await storeDockerLogs(store, check);
  await store.addCheck(check);
  const monitor = await store.monitor(source.id, source.teamId, true) || source;
  const previousStatus = monitor.status;
  if (check.egressStatus !== "degraded") {
    const windowSize = monitor.type === "heartbeat" ? 1 : monitor.statusWindowSize, threshold = monitor.type === "heartbeat" ? 100 : monitor.statusWindowThreshold;
    const statusWindow = [...monitor.statusWindow, check.status].slice(-windowSize);
    let status = monitor.status;
    if (["initializing", "maintenance", "paused"].includes(status)) status = check.status ? "up" : "down";
    if (statusWindow.length >= windowSize) {
      const failureRate = statusWindow.filter(value => !value).length / statusWindow.length * 100;
      if (failureRate >= threshold) status = "down";
      else if (status === "down") status = "up";
      if (status !== "down" && monitor.type === "hardware") {
        const thresholds: Record<string, number> = { cpu: monitor.cpuAlertThreshold, memory: monitor.memoryAlertThreshold, disk: monitor.diskAlertThreshold, temp: monitor.tempAlertThreshold };
        const breaches: Record<string, boolean> = {
          cpu: Number(check.cpu?.usage_percent ?? -1) > thresholds.cpu! / 100,
          memory: Number(check.memory?.usage_percent ?? -1) > thresholds.memory! / 100,
          disk: Boolean(check.disk?.some(d => Number(d?.usage_percent) > thresholds.disk! / 100)),
          temp: Boolean(check.cpu?.temperature?.some((t: number) => t > thresholds.temp!)),
        };
        const counters: Record<string, number> = {};
        for (const key of ["cpu", "memory", "disk", "temp"]) counters[key] = breaches[key] ? Math.max(0, Number((monitor as any)[`${key}AlertCounter`]) - 1) : 5;
        Object.assign(monitor, { cpuAlertCounter: counters.cpu, memoryAlertCounter: counters.memory, diskAlertCounter: counters.disk, tempAlertCounter: counters.temp });
        if (Object.values(counters).some(value => value === 0)) status = "breached";
        else if (Object.values(breaches).every(value => !value) && status === "breached") status = "up";
        (monitor as any).hardwareBreaches = breaches;
      }
      if (status !== "down" && monitor.type === "docker" && check.containers) {
        const breaching = check.containers.some(container => (monitor.dockerAlertOnStopped && ["exited", "dead"].includes(container.state)) || (monitor.dockerAlertOnUnhealthy && container.health === "unhealthy"));
        if (breaching) status = "breached"; else if (status === "breached") status = "up";
      }
    }
    const recentChecks = [...monitor.recentChecks, snapshot(check)].slice(-50);
    const total = recentChecks.length, uptimePercentage = total ? recentChecks.filter(item => item.status).length / total : monitor.uptimePercentage;
    Object.assign(monitor, { status, statusWindow, recentChecks, uptimePercentage, lastEvaluatedAt: Date.now(), nextCheckAt: Date.now() + monitor.interval });
    await updateStats(store, monitor, check);
    await store.updateMonitor(monitor.id, monitor.teamId, monitor);
    if (status !== previousStatus) await transition(store, monitor, previousStatus, check, (monitor as any).hardwareBreaches);
  } else {
    await store.updateMonitor(monitor.id, monitor.teamId, { statusWindow: [], lastEvaluatedAt: Date.now(), nextCheckAt: Date.now() + monitor.interval });
  }
  return monitor;
}

export async function runMonitor(store: Store, monitor: Monitor): Promise<void> {
  const windows = await store.docs("maintenanceWindows", monitor.teamId, undefined, 1000);
  if (windows.some(window => window.monitorIds?.includes(monitor.id) && maintenanceActive(window, new Date()))) {
    await store.updateMonitor(monitor.id, monitor.teamId, { status: "maintenance", statusWindow: [], lastEvaluatedAt: Date.now(), nextCheckAt: Date.now() + monitor.interval });
    return;
  }
  if (monitor.type === "heartbeat") {
    const expired = !monitor.lastEvaluatedAt || Date.now() - monitor.lastEvaluatedAt >= monitor.interval;
    if (!expired) { await store.updateMonitor(monitor.id, monitor.teamId, { nextCheckAt: monitor.lastEvaluatedAt + monitor.interval }); return; }
    const timestamp = nowIso(), check: Check = { id: id(), metadata: { monitorId: monitor.id, teamId: monitor.teamId, type: "heartbeat" }, status: false, responseTime: 0, statusCode: 5000, message: "Heartbeat was not received within its alert window", createdAt: timestamp, updatedAt: timestamp };
    await recordCheck(store, monitor, check);
    return;
  }
  try {
    const check = await executeCheck(store, monitor);
    await recordCheck(store, monitor, check);
    if (monitor.geoCheckEnabled && ["http", "ping"].includes(monitor.type)) await runGeoCheck(store, monitor);
  } catch (error) {
    if (error instanceof MeasurementUnavailable) {
      console.warn(JSON.stringify({ event: "monitor_measurement_unavailable", monitorId: monitor.id, message: error.message }));
      await store.updateMonitor(monitor.id, monitor.teamId, { nextCheckAt: Date.now() + Math.max(60_000, monitor.interval) });
      return;
    }
    const timestamp = nowIso(), check: Check = { id: id(), metadata: { monitorId: monitor.id, teamId: monitor.teamId, type: monitor.type }, status: false, responseTime: 0, statusCode: 5000, message: error instanceof Error ? error.message : String(error), createdAt: timestamp, updatedAt: timestamp };
    await recordCheck(store, monitor, check);
  }
}

async function runGeoCheck(store: Store, monitor: Monitor) {
  const previous = await store.docs("geoChecks", monitor.teamId, monitor.id, 1);
  if (previous[0] && Date.now() - Date.parse(previous[0].createdAt) < monitor.geoCheckInterval) return;
  try {
    const response = await fetch("https://api.globalping.io/v1/measurements", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: monitor.type, target: monitor.url.replace(/^https?:\/\//, ""), locations: monitor.geoCheckLocations.map(continent => ({ continent })), limit: monitor.geoCheckLocations.length }), signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return;
    const measurement: any = await response.json();
    let result: any;
    for (let attempt = 0; attempt < 4; attempt++) {
      await new Promise(resolve => setTimeout(resolve, attempt ? 1500 : 0));
      const poll = await fetch(`https://api.globalping.io/v1/measurements/${encodeURIComponent(measurement.id)}`, { signal: AbortSignal.timeout(5000) });
      result = await poll.json();
      if (result.status === "finished") break;
    }
    if (result?.status !== "finished") return;
    const results = (result.results || []).map((entry: any) => ({ location: { ...entry.probe, state: entry.probe.state || "" }, status: entry.result.statusCode ? isUpCode(entry.result.statusCode, monitor.customUpCodes) : entry.result.stats?.loss === 0, statusCode: entry.result.statusCode || (entry.result.stats?.loss === 0 ? 200 : 5000), timings: entry.result.timings || { total: entry.result.stats?.avg || 0, dns: 0, tcp: 0, tls: 0, firstByte: 0, download: 0 } }));
    await store.putDoc("geoChecks", { monitorId: monitor.id, metadata: { monitorId: monitor.id, teamId: monitor.teamId, type: monitor.type }, results, expiry: new Date(Date.now() + 30 * 86_400_000).toISOString(), __v: 0 }, monitor.teamId, monitor.id);
  } catch { /* Geo checks are best-effort and never change primary status. */ }
}

export async function runDueMonitors(env: Env["Bindings"]): Promise<{ processed: number; failed: number; claimed: number }> {
  const store = new Store(env), batchSize = clampInt(env.CHECK_BATCH_SIZE, 4, 1, 500), concurrency = clampInt(env.CHECK_CONCURRENCY, 2, 1, 6);
  const candidates = await store.dueMonitors(batchSize, Date.now()), monitors: Monitor[] = [];
  for (const candidate of candidates) {
    const claimed = await store.claimMonitor(candidate, Date.now() + 5 * 60_000);
    if (claimed) monitors.push(claimed);
  }
  let processed = 0, failed = 0;
  for (let offset = 0; offset < monitors.length; offset += concurrency) {
    const results = await Promise.allSettled(monitors.slice(offset, offset + concurrency).map(monitor => runMonitor(store, monitor)));
    for (const result of results) { processed++; if (result.status === "rejected") failed++; }
  }
  if (new Date().getUTCMinutes() === 0) {
    const settings = await store.settings(true), retention = Number(settings.checkTTL || env.RETENTION_DAYS || 30);
    if (retention !== 366) await env.DB.prepare("DELETE FROM checks WHERE created_ms<?").bind(Date.now() - retention * 86_400_000).run();
    const oldLogs = await env.DB.prepare("SELECT id,r2_key FROM docker_logs WHERE checked_ms<? LIMIT 1000").bind(Date.now() - 7 * 86_400_000).all<Record<string, any>>();
    if (oldLogs.results.length) {
      await env.FILES.delete(oldLogs.results.map(row => String(row.r2_key)));
      await env.DB.batch(oldLogs.results.map(row => env.DB.prepare("DELETE FROM docker_logs WHERE id=?").bind(row.id)));
    }
    await env.DB.prepare("DELETE FROM rate_limits WHERE expires_at<?").bind(Date.now()).run();
    await env.DB.prepare("DELETE FROM sessions WHERE expires_at<? OR revoked_at IS NOT NULL").bind(Date.now()).run();
  }
  return { processed, failed, claimed: monitors.length };
}
