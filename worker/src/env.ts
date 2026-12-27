import type { Context, Next } from "hono";

export type Env = {
  Bindings: {
    DB: D1Database;
    FILES: R2Bucket;
    ASSETS: Fetcher;
    JWT_SECRET: string;
    ENCRYPTION_KEY?: string;
    CLIENT_HOST: string;
    TOKEN_TTL_SECONDS?: string;
    CHECK_BATCH_SIZE?: string;
    CHECK_CONCURRENCY?: string;
    CHECK_TIMEOUT_MS?: string;
    RETENTION_DAYS?: string;
    STATUS_PAGE_THEMES_ENABLED?: string;
    TELEMETRY_ENABLED?: string;
    TELEMETRY_URL?: string;
    PROBE_URL?: string;
    PROBE_SECRET?: string;
    PAGESPEED_API_KEY?: string;
  };
  Variables: {
    requestId: string;
    user?: AuthUser;
    statusPage?: Record<string, unknown>;
  };
};

export type AuthUser = {
  id: string;
  teamId: string;
  email: string;
  role: string[];
  sessionId: string;
  tokenVersion: number;
};

export type AppContext = Context<Env>;

const STATIC_SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
};

export async function securityMiddleware(c: AppContext, next: Next): Promise<Response | void> {
  c.set("requestId", c.req.header("CF-Ray")?.slice(0, 64) || crypto.randomUUID());
  await next();
  const response = c.res;
  for (const [key, value] of Object.entries(STATIC_SECURITY_HEADERS)) response.headers.set(key, value);
  response.headers.set("X-Request-Id", c.get("requestId"));
  response.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  response.headers.set("Cache-Control", response.headers.get("Cache-Control") || "no-store");
  if (c.req.path.startsWith("/api/") || c.req.path === "/config.js") {
    response.headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  }
}
