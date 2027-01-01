import { Hono } from "hono";
import type { Context } from "hono";
import { jwtMiddleware, registerAuthRoutes, roles } from "./auth";
import { runDueMonitors } from "./check-engine";
import { Store } from "./db";
import { securityMiddleware, type Env } from "./env";
import { registerEmailTemplateRoutes } from "./email-customization";
import { registerHeartbeatRoutes } from "./heartbeat";
import { registerMonitorRoutes } from "./monitors";
import { registerNotificationRoutes } from "./notifications";
import { originError, probeNodeAvailable, registerProbeNodeRoutes } from "./probe-nodes";
import { registerResourceRoutes } from "./resources";
import { registerStatusPageRoutes } from "./status-pages";
import { processSubscriberDeliveries, registerSubscriberRoutes } from "./subscribers";
import { fail, HttpError, nowIso, ok } from "./utils";

export const app = new Hono<Env>();
app.use("*", securityMiddleware);

function configurationError(env: Env["Bindings"]): string | null {
  if (!env.DB || !env.FILES) return "Required storage bindings are missing";
  if (typeof env.JWT_SECRET !== "string" || env.JWT_SECRET.length < 32) return "JWT_SECRET must contain at least 32 characters";
  if (typeof env.ENCRYPTION_KEY !== "string" || env.ENCRYPTION_KEY.length < 32) return "ENCRYPTION_KEY must contain at least 32 characters";
  try {
    const client = new URL(env.CLIENT_HOST);
    if (!["http:", "https:"].includes(client.protocol) || client.username || client.password) return "CLIENT_HOST is invalid";
    if (client.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(client.hostname)) return "CLIENT_HOST must use HTTPS";
    if (env.PROBE_URL) {
      const probe = new URL(env.PROBE_URL), probeError = originError(env.PROBE_URL, "https", "PROBE_URL");
      if (probeError) return probeError;
      if (!env.PROBE_SECRET || env.PROBE_SECRET.length < 32) return "PROBE_SECRET must contain at least 32 characters";
      if (Boolean(env.PROBE_ACCESS_CLIENT_ID) !== Boolean(env.PROBE_ACCESS_CLIENT_SECRET)) return "Both probe Access credentials are required";
      if (env.PROBE_ACCESS_CLIENT_ID && probe.protocol !== "https:") return "Probe Access credentials require HTTPS";
    }
  } catch { return "Application URL configuration is invalid"; }
  return null;
}

app.use("/api/*", async (c, next) => {
  const error = configurationError(c.env);
  if (error) return fail(c, "Application is not configured securely", 503);
  const origin = c.req.header("Origin");
  if (origin) {
    let allowed = false;
    try { const value = new URL(origin); allowed = value.origin === new URL(c.env.CLIENT_HOST).origin || value.origin === new URL(c.req.url).origin; } catch { /* rejected below */ }
    if (!allowed) return fail(c, "Origin is not allowed", 403);
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Vary", "Origin");
    c.header("Access-Control-Allow-Headers", "Authorization, Content-Type");
    c.header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    c.header("Access-Control-Max-Age", "600");
  }
  if (c.req.method === "OPTIONS") return c.body(null, 204);
  await next();
});

registerAuthRoutes(app);
registerHeartbeatRoutes(app);
registerStatusPageRoutes(app);
registerSubscriberRoutes(app);
registerMonitorRoutes(app);
registerNotificationRoutes(app);
registerEmailTemplateRoutes(app);
registerProbeNodeRoutes(app);
registerResourceRoutes(app);

app.get("/livez", c => c.json({ success: true, status: "ok", timestamp: nowIso() }));
app.get("/api/v1/health", c => c.json({ status: "OK" }));
app.get("/readyz", async c => {
  const error = configurationError(c.env);
  if (error) return c.json({ success: false, status: "not_ready" }, 503);
  try { await c.env.DB.prepare("SELECT 1 AS ready").first(); }
  catch { return c.json({ success: false, status: "not_ready" }, 503); }
  return c.json({ success: true, status: "ready", database: "ok", protocolProbeConfigured: await probeNodeAvailable(new Store(c.env)) });
});
app.get("/metrics", jwtMiddleware, roles("admin", "superadmin"), async c => {
  const teamId = c.get("user")!.teamId;
  const row = await c.env.DB.prepare("SELECT COUNT(*) AS monitors,SUM(CASE WHEN is_active=1 THEN 1 ELSE 0 END) AS active,SUM(CASE WHEN status='down' THEN 1 ELSE 0 END) AS down FROM monitors WHERE team_id=?").bind(teamId).first<Record<string, any>>();
  return c.json({ success: true, data: { scheduler: "cloudflare-cron", monitorCount: Number(row?.monitors || 0), activeMonitors: Number(row?.active || 0), downMonitors: Number(row?.down || 0), durableObjects: 0, queues: 0 } });
});
app.get("/config.js", c => {
  // Always identify the admin origin explicitly. Using the request origin here
  // makes every custom status-page hostname mistake itself for the admin host.
  const config = { apiBaseUrl: "/api/v1", clientHost: new URL(c.env.CLIENT_HOST).origin, logLevel: "error" };
  c.header("Content-Type", "application/javascript; charset=utf-8");
  c.header("Cache-Control", "no-store");
  return c.body(`window.__CHECKMATE_CONFIG__=${JSON.stringify(config).replace(/</g, "\\u003c")};`);
});

app.onError((error: Error, c: Context<Env>) => {
  if (error instanceof HttpError) return fail(c as any, error.message, error.status, error.details);
  console.error(JSON.stringify({
    level: "error",
    requestId: c.get("requestId"),
    method: c.req.method,
    path: c.req.path,
    errorName: error.name,
    errorMessage: String(error.message || "Unknown error").slice(0, 500),
  }));
  return fail(c as any, "Internal server error", 500, { requestId: c.get("requestId") });
});
app.notFound(c => c.req.path.startsWith("/api/") ? fail(c, "Route not found", 404) : c.env.ASSETS.fetch(c.req.raw));

export default {
  fetch: app.fetch,
  scheduled(_event: ScheduledEvent, env: Env["Bindings"], context: ExecutionContext) {
    context.waitUntil(runDueMonitors(env).finally(() => processSubscriberDeliveries(env).catch(error => {
      console.error(JSON.stringify({ level: "error", message: "Subscriber delivery failed", errorMessage: String(error instanceof Error ? error.message : error).slice(0, 500) }));
    })));
  },
};
