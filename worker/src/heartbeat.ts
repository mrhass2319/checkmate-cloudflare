import { rateLimit } from "./auth";
import { maintenanceActive, recordCheck } from "./check-engine";
import { sha256 } from "./crypto";
import { Store } from "./db";
import type { AppContext } from "./env";
import type { Check, Monitor } from "./types";
import { fail, id, nowIso } from "./utils";

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DEFAULT_INTERVAL = 24 * 60 * 60 * 1000;
const MAX_INTERVAL = 31 * 24 * 60 * 60 * 1000;

function boolean(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  if (["true", "1"].includes(value)) return true;
  if (["false", "0"].includes(value)) return false;
  return undefined;
}

async function ping(c: AppContext, action: "success" | "fail", exitCode?: number) {
  if (!await rateLimit(c, "heartbeat", 120, 60_000)) return fail(c, "Too many heartbeat requests", 429);
  const pingKey = c.req.param("pingKey") || "", slug = c.req.param("slug") || "";
  if (pingKey.length < 16 || pingKey.length > 64 || slug.length > 64 || !SLUG.test(slug)) return fail(c, "Heartbeat not found", 404);
  const create = boolean(c.req.query("create"));
  if (c.req.query("create") !== undefined && create === undefined) return fail(c, "Invalid create flag");
  const duration = c.req.query("duration") === undefined ? 0 : Number(c.req.query("duration"));
  const interval = c.req.query("interval") === undefined ? DEFAULT_INTERVAL : Number(c.req.query("interval"));
  if (!Number.isInteger(duration) || duration < 0 || duration > 7 * 86_400_000) return fail(c, "Invalid duration");
  if (!Number.isInteger(interval) || interval < 60_000 || interval > MAX_INTERVAL) return fail(c, "Heartbeat interval must be between 60000 and 2678400000 milliseconds");
  const message = (c.req.query("msg") || "").slice(0, 500);

  const store = new Store(c.env), team = await c.env.DB.prepare("SELECT * FROM teams WHERE heartbeat_key_hash=?").bind(await sha256(pingKey)).first<Record<string, any>>();
  if (!team) return fail(c, "Heartbeat not found", 404);
  const row = await c.env.DB.prepare("SELECT id FROM monitors WHERE team_id=? AND heartbeat_slug=? AND type='heartbeat'").bind(team.id, slug).first<Record<string, any>>();
  let monitor = row ? await store.monitor(row.id, team.id, true) : null;
  if (!monitor && create) {
    if (!await rateLimit(c, "heartbeat-create", 20, 3_600_000, team.id)) return fail(c, "Heartbeat auto-create limit reached", 429);
    const users = await store.users(team.id);
    const owner = users.find(user => user.id === team.heartbeat_key_created_by) || users.find(user => user.role?.includes("superadmin"));
    if (!owner) return fail(c, "Heartbeat not found", 404);
    try {
      monitor = await store.createMonitor({ type: "heartbeat", name: slug, heartbeatSlug: slug, interval }, team.id, owner.id);
    } catch (error) {
      if (!String((error as Error)?.message).includes("UNIQUE")) throw error;
      const raced = await c.env.DB.prepare("SELECT id FROM monitors WHERE team_id=? AND heartbeat_slug=? AND type='heartbeat'").bind(team.id, slug).first<Record<string, any>>();
      monitor = raced ? await store.monitor(raced.id, team.id, true) : null;
    }
  }
  if (!monitor) return fail(c, "Heartbeat not found", 404);
  if (!monitor.isActive) return c.json({ success: true, msg: "Heartbeat received", data: { received: true } });

  const now = Date.now();
  await store.updateMonitor(monitor.id, monitor.teamId, { nextCheckAt: now + monitor.interval });
  const windows = await store.docs("maintenanceWindows", monitor.teamId);
  if (windows.some(window => window.monitorIds?.includes(monitor.id) && maintenanceActive(window, new Date(now)))) {
    return c.json({ success: true, msg: "Heartbeat received", data: { received: true } });
  }
  const failed = action === "fail" || (exitCode !== undefined && exitCode > 0);
  const timestamp = nowIso();
  const check: Check = {
    id: id(), metadata: { monitorId: monitor.id, teamId: monitor.teamId, type: "heartbeat" }, status: !failed,
    responseTime: duration, statusCode: failed ? 500 : 200,
    message: message || (exitCode !== undefined && exitCode > 0 ? `Exited with code ${exitCode}` : failed ? "Reported failure" : "Ping received"),
    createdAt: timestamp, updatedAt: timestamp,
  };
  await recordCheck(store, monitor, check);
  return c.json({ success: true, msg: "Heartbeat received", data: { received: true } });
}

export function registerHeartbeatRoutes(app: any) {
  for (const method of ["get", "post"] as const) {
    app[method]("/api/v1/heartbeat/:pingKey/:slug", (c: AppContext) => ping(c, "success"));
    app[method]("/api/v1/heartbeat/:pingKey/:slug/fail", (c: AppContext) => ping(c, "fail"));
    app[method]("/api/v1/heartbeat/:pingKey/:slug/:exitCode", (c: AppContext) => {
      const raw = c.req.param("exitCode")!, exitCode = Number(raw);
      if (!/^\d{1,3}$/.test(raw) || !Number.isInteger(exitCode) || exitCode > 255) return fail(c, "Invalid exit code");
      return ping(c, exitCode === 0 ? "success" : "fail", exitCode);
    });
  }
}
