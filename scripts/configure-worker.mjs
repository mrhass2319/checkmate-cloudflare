import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const configPath = path.join(root, "worker", "wrangler.jsonc");
const config = JSON.parse(await readFile(configPath, "utf8"));
const overrides = [];
const productionDeploy = process.argv.includes("--require-production-origin");

function validateOrigin(value, name, { production = false, required = false } = {}) {
  if (!value) {
    if (required) throw new Error(`${name} is required for deployment.`);
    return undefined;
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute URL.`);
  }
  const loopback = ["127.0.0.1", "localhost"].includes(parsed.hostname);
  if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
    throw new Error(`${name} must be an HTTP(S) origin without credentials, a path, query, or fragment.`);
  }
  if (parsed.protocol !== "https:" && (!loopback || production)) throw new Error(`${name} must use HTTPS outside local development.`);
  const reservedTld = ["example", "invalid", "test", "localhost"].includes(parsed.hostname.split(".").at(-1));
  const documentationDomain = ["example.com", "example.net", "example.org"].some(domain => parsed.hostname === domain || parsed.hostname.endsWith(`.${domain}`));
  if (production && (loopback || reservedTld || documentationDomain)) {
    throw new Error(`${name} still contains a local or documentation-only origin.`);
  }
  return parsed.origin;
}

const databaseId = process.env.CHECKMATE_D1_DATABASE_ID;
if (databaseId) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(databaseId)) {
    throw new Error("CHECKMATE_D1_DATABASE_ID must be a valid UUID.");
  }
  config.d1_databases[0].database_id = databaseId;
  overrides.push("D1 database");
}

const bucketName = process.env.CHECKMATE_R2_BUCKET_NAME;
if (bucketName) {
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucketName)) throw new Error("CHECKMATE_R2_BUCKET_NAME is invalid.");
  config.r2_buckets[0].bucket_name = bucketName;
  overrides.push("R2 bucket");
}

const clientHost = validateOrigin(process.env.CHECKMATE_CLIENT_HOST, "CHECKMATE_CLIENT_HOST", { production: productionDeploy });
if (clientHost) {
  config.vars.CLIENT_HOST = clientHost;
  overrides.push("admin origin");
}

const probeUrl = validateOrigin(process.env.CHECKMATE_PROBE_URL, "CHECKMATE_PROBE_URL", { production: true });
if (probeUrl) {
  config.vars.PROBE_URL = probeUrl;
  overrides.push("probe origin");
}

// Comma-separated BINDING=service-id pairs, e.g. PROBE_VPC_HOME=<uuid>,PROBE_VPC_LAB=<uuid>.
const vpcServices = process.env.CHECKMATE_PROBE_VPC_SERVICES;
if (vpcServices) {
  const entries = vpcServices.split(",").map(entry => entry.trim()).filter(Boolean).map(entry => {
    const [binding, serviceId, ...rest] = entry.split("=").map(part => part.trim());
    if (rest.length || !/^PROBE_VPC_[A-Z0-9_]{1,40}$/.test(binding || "") || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(serviceId || "")) {
      throw new Error("CHECKMATE_PROBE_VPC_SERVICES must contain PROBE_VPC_<NAME>=<VPC service UUID> pairs.");
    }
    return { binding, service_id: serviceId };
  });
  if (!entries.length || new Set(entries.map(entry => entry.binding)).size !== entries.length) throw new Error("CHECKMATE_PROBE_VPC_SERVICES must list each binding once.");
  config.vpc_services = entries;
  overrides.push("Workers VPC probe bindings");
}

const retention = process.env.CHECKMATE_RETENTION_DAYS;
if (retention) {
  if (!/^\d+$/.test(retention) || Number(retention) < 1 || Number(retention) > 366) {
    throw new Error("CHECKMATE_RETENTION_DAYS must be an integer from 1 to 366.");
  }
  config.vars.RETENTION_DAYS = retention;
  overrides.push("retention");
}

if (process.env.CHECKMATE_CERTIFICATE_BROWSER === "true") {
  config.browser = { binding: "CERTIFICATE_BROWSER" };
  overrides.push("optional Browser Run binding");
}

if (productionDeploy) validateOrigin(config.vars.CLIENT_HOST, "CLIENT_HOST", { production: true, required: true });

if (overrides.length) {
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  console.log(`Applied ${overrides.length} private deployment override${overrides.length === 1 ? "" : "s"}. Values are not printed.`);
}
