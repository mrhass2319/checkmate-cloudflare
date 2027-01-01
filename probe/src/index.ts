import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { AuthError, ReplayGuard, verifySignedRequest } from "./auth.js";
import { executeCheck, supportedGames } from "./checker.js";
import { certificate, domainExpiry, sendEmail } from "./integrations.js";

const MAX_BODY = 1_048_576;
const monitorSchema = z.object({
  id: z.string().min(1).max(128), teamId: z.string().min(1).max(128),
  type: z.enum(["http", "ping", "pagespeed", "hardware", "docker", "port", "game", "grpc", "websocket", "dns"]),
  url: z.string().min(1).max(4096), method: z.enum(["GET", "HEAD"]).default("GET"),
  secret: z.string().max(64_000).optional(), ignoreTlsErrors: z.boolean().default(false),
  customUpCodes: z.array(z.number().int().min(100).max(999)).max(50).default([]),
  useAdvancedMatching: z.boolean().default(false), jsonPath: z.string().max(1000).optional(),
  matchMethod: z.enum(["equal", "include", "regex", ""]).optional(), expectedValue: z.string().max(4000).optional(),
  port: z.number().int().min(1).max(65535).optional(), gameId: z.string().max(255).optional(),
  grpcServiceName: z.string().max(500).optional(), strategy: z.enum(["desktop", "mobile"]).optional(),
  dockerLogsEnabled: z.boolean().default(false), dockerTlsCa: z.string().max(64_000).optional(),
  dockerTlsCert: z.string().max(64_000).optional(), dockerTlsKey: z.string().max(64_000).optional(),
  dnsServer: z.string().max(255).optional(), dnsRecordType: z.string().max(10).optional(),
}).passthrough();
const checkSchema = z.object({
  monitor: monitorSchema,
  proxy: z.object({ protocol: z.enum(["http", "https"]), host: z.string().min(1).max(255), port: z.number().int().min(1).max(65535), username: z.string().max(500).optional(), password: z.string().max(4096).optional() }).optional(),
  pagespeedApiKey: z.string().max(500).optional(),
});
const emailSchema = z.object({
  to: z.string().email().max(254), subject: z.string().min(1).max(500).refine(value => !/[\r\n]/.test(value)), html: z.string().max(500_000),
  text: z.string().max(65_536).optional(),
  headers: z.object({ "List-Unsubscribe": z.string().max(900).refine(value => !/[\r\n]/.test(value)).optional(), "List-Unsubscribe-Post": z.literal("List-Unsubscribe=One-Click").optional() }).strict().optional(),
  config: z.object({
    systemEmailHost: z.string().min(1).max(255), systemEmailPort: z.coerce.number().int().min(1).max(65535),
    systemEmailAddress: z.string().email().max(254), systemEmailDisplayName: z.string().max(200).optional(),
    systemEmailUser: z.string().max(500).optional(), systemEmailPassword: z.string().max(4096).optional(),
    systemEmailConnectionHost: z.string().max(255).optional(), systemEmailTLSServername: z.string().max(255).optional(),
    systemEmailSecure: z.boolean().optional(), systemEmailPool: z.boolean().optional(), systemEmailIgnoreTLS: z.boolean().optional(),
    systemEmailRequireTLS: z.boolean().optional(), systemEmailRejectUnauthorized: z.boolean().optional(),
  }).passthrough(),
});

function send(res: ServerResponse, status: number, value: unknown) {
  const body = JSON.stringify(value);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'" });
  res.end(body);
}
async function readBody(req: IncomingMessage): Promise<Buffer> {
  const length = Number(req.headers["content-length"] || 0);
  if (!Number.isFinite(length) || length < 0 || length > MAX_BODY) throw new AuthError("Request body too large", 413);
  if (!/^application\/json\s*(?:;|$)/i.test(String(req.headers["content-type"] || ""))) throw new AuthError("Content-Type must be application/json", 415);
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let size = 0, tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) { tooLarge = true; chunks.length = 0; }
      else if (!tooLarge) chunks.push(chunk);
    });
    req.on("end", () => tooLarge ? rejectBody(new AuthError("Request body too large", 413)) : resolveBody(Buffer.concat(chunks)));
    req.on("error", rejectBody);
  });
}

export function createProbeServer(secret: string) {
  if (secret.length < 32) throw new Error("PROBE_SECRET must contain at least 32 characters");
  const replay = new ReplayGuard();
  let active = 0;
  return http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/livez") return send(res, 200, { status: "ok" });
    const operation = req.url?.match(/^\/v1\/(check|certificate|domain|email|games)\/?$/)?.[1];
    if (req.method !== "POST" || !operation) return send(res, 404, { error: "Not found" });
    if (active >= 64) return send(res, 429, { error: "Probe is busy" });
    active++;
    try {
      const raw = await readBody(req);
      verifySignedRequest(raw, req.headers, secret, replay);
      let input: any;
      try { input = JSON.parse(raw.toString("utf8")); }
      catch { throw new AuthError("Invalid JSON body", 400); }
      let result: any;
      if (operation === "check") {
        const parsed = checkSchema.safeParse(input);
        if (!parsed.success) throw new AuthError("Invalid check request", 400);
        result = await executeCheck(parsed.data as any);
        if (!["hardware", "docker", "pagespeed"].includes(parsed.data.monitor.type)) result.payload = null;
      } else if (operation === "certificate" || operation === "domain") {
        const monitor = monitorSchema.parse(input.monitor);
        result = operation === "certificate" ? await certificate(monitor) : await domainExpiry(monitor);
      } else if (operation === "email") {
        const parsed = emailSchema.safeParse(input);
        if (!parsed.success) throw new AuthError("Invalid email request", 400);
        result = await sendEmail(parsed.data);
      } else result = supportedGames();
      return send(res, 200, result);
    } catch (error) {
      if (error instanceof AuthError) return send(res, error.status, { error: error.message });
      if (error instanceof z.ZodError) return send(res, 400, { error: "Invalid request" });
      return send(res, 500, { error: "Probe operation failed" });
    } finally { active--; }
  });
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const secret = process.env.PROBE_SECRET;
  if (!secret || secret.length < 32) throw new Error("PROBE_SECRET must contain at least 32 characters");
  const server = createProbeServer(secret);
  server.requestTimeout = 75_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5000;
  const port = Number(process.env.PORT || 8080), host = process.env.HOST || "127.0.0.1";
  server.listen(port, host, () => console.log(`Checkmate protocol probe listening on ${host}:${port}`));
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => server.close(() => process.exit(0)));
}
