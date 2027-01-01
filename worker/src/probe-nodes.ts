import { roles } from "./auth";
import { decrypt, encrypt, hmac, randomToken } from "./crypto";
import { Store } from "./db";
import type { AppContext, Env } from "./env";
import { readLookupBody } from "./public-lookup-http";
import { body, fail, HttpError, nowIso, ok, param } from "./utils";

type Bindings = Env["Bindings"];
export const ENV_NODE_ID = "env";
const COLLECTION = "probe_nodes", MAX_NODES = 50;
const BINDING_PATTERN = /^PROBE_VPC_[A-Z0-9_]{1,40}$/;
const admin = roles("admin", "superadmin");

export type ProbeTransport = "https" | "vpc";
type StoredNode = {
  id: string; name: string; transport: ProbeTransport; url: string; vpcBinding?: string;
  secret: string; accessClientId?: string; accessClientSecret?: string; isDefault?: boolean;
  createdAt: string; updatedAt: string;
};
export type ProbeNode = {
  id: string; name: string; url: URL; secret: string;
  accessClientId?: string; accessClientSecret?: string; fetcher?: Fetcher;
};

const isLoopback = (url: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

// Returns an error message, or null when the origin is acceptable for the transport.
export function originError(value: string, transport: ProbeTransport, label = "Node URL"): string | null {
  let url: URL;
  try { url = new URL(value); } catch { return `${label} must be a valid URL`; }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return `${label} must be an origin without credentials or a path`;
  // VPC traffic is carried inside the Tunnel, so plain HTTP to the private origin is acceptable.
  if (transport === "vpc") return ["http:", "https:"].includes(url.protocol) ? null : `${label} must use HTTP or HTTPS`;
  return url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url)) ? null : `${label} must use HTTPS`;
}

export function vpcBindings(env: Bindings): string[] {
  return Object.keys(env).filter(key => BINDING_PATTERN.test(key) && typeof (env as any)[key]?.fetch === "function").sort();
}

function envNode(env: Bindings): ProbeNode | null {
  if (!env.PROBE_URL || !env.PROBE_SECRET) return null;
  return { id: ENV_NODE_ID, name: "Worker variables (legacy)", url: new URL(env.PROBE_URL), secret: env.PROBE_SECRET, accessClientId: env.PROBE_ACCESS_CLIENT_ID, accessClientSecret: env.PROBE_ACCESS_CLIENT_SECRET };
}

async function storedNodes(store: Store): Promise<StoredNode[]> {
  return (await store.docs(COLLECTION, undefined, undefined, MAX_NODES)) as unknown as StoredNode[];
}
async function storedNode(store: Store, nodeId: string): Promise<StoredNode | null> {
  return (await store.getDoc(COLLECTION, nodeId, undefined, true)) as unknown as StoredNode | null;
}

async function toProbeNode(env: Bindings, node: StoredNode): Promise<ProbeNode> {
  const fetcher = node.transport === "vpc" ? (env as any)[node.vpcBinding ?? ""] as Fetcher | undefined : undefined;
  if (node.transport === "vpc" && (!node.vpcBinding || !BINDING_PATTERN.test(node.vpcBinding) || typeof fetcher?.fetch !== "function")) {
    throw new Error(`Private node "${node.name}" uses a Workers VPC binding that is not configured in this Worker`);
  }
  return {
    id: node.id, name: node.name, url: new URL(node.url), fetcher,
    secret: await decrypt(env.ENCRYPTION_KEY, node.secret),
    ...(node.transport === "https" && node.accessClientId && node.accessClientSecret ? {
      accessClientId: await decrypt(env.ENCRYPTION_KEY, node.accessClientId),
      accessClientSecret: await decrypt(env.ENCRYPTION_KEY, node.accessClientSecret),
    } : {}),
  };
}

// Resolves an explicit node, or the default node (a D1 node marked default, then the legacy Worker variables).
export async function resolveProbeNode(store: Store, nodeId?: string | null, operation = "this feature"): Promise<ProbeNode> {
  if (nodeId && nodeId !== ENV_NODE_ID) {
    const node = await storedNode(store, nodeId);
    if (!node) throw new Error("The private node assigned to this monitor no longer exists");
    return toProbeNode(store.env, node);
  }
  if (!nodeId) {
    const node = (await storedNodes(store)).find(item => item.isDefault);
    if (node) return toProbeNode(store.env, node);
  }
  const legacy = envNode(store.env);
  if (legacy) return legacy;
  throw new Error(`A private monitoring node is required for ${operation}`);
}

export async function probeNodeAvailable(store: Store, nodeId?: string | null): Promise<boolean> {
  try { await resolveProbeNode(store, nodeId); return true; } catch { return false; }
}

export async function callProbe(node: ProbeNode, operation: string, payload: Record<string, any>, timeoutMs = 45_000): Promise<any> {
  const error = originError(node.url.origin + "/", node.fetcher ? "vpc" : "https", "Private node URL");
  if (error) throw new Error(error);
  if (Boolean(node.accessClientId) !== Boolean(node.accessClientSecret)) throw new Error("Both probe Access credentials are required");
  if (node.accessClientId && node.url.protocol !== "https:") throw new Error("Probe Access credentials require HTTPS");
  const body = JSON.stringify(payload), timestamp = String(Date.now()), nonce = randomToken(16);
  const signature = await hmac(node.secret, `${timestamp}.${nonce}.${body}`);
  const init: RequestInit = {
    method: "POST",
    headers: {
      "Content-Type": "application/json", "X-Checkmate-Timestamp": timestamp, "X-Checkmate-Nonce": nonce, "X-Checkmate-Signature": signature, "User-Agent": "Checkmate-Cloudflare/3.13.1",
      ...(node.accessClientId && node.accessClientSecret ? { "CF-Access-Client-Id": node.accessClientId, "CF-Access-Client-Secret": node.accessClientSecret } : {}),
    },
    body,
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  };
  const target = new URL(`/v1/${operation}`, node.url);
  const response = node.fetcher ? await node.fetcher.fetch(target.toString(), init) : await fetch(target, init);
  const text = new TextDecoder().decode(await readLookupBody(response, 8_388_608));
  let result: any;
  try { result = JSON.parse(text); } catch { throw new Error(`Protocol probe returned an invalid response (${response.status})`); }
  if (!response.ok) throw new Error(result?.error || `Protocol probe failed (${response.status})`);
  return result;
}

async function monitorCounts(env: Bindings): Promise<Map<string, number>> {
  const rows = await env.DB.prepare("SELECT json_extract(data,'$.probeNodeId') AS node, COUNT(*) AS total FROM monitors WHERE json_extract(data,'$.probeNodeId') IS NOT NULL GROUP BY node").all<{ node: string; total: number }>();
  return new Map((rows.results ?? []).map(row => [row.node, Number(row.total)]));
}

function text(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new HttpError(400, `${field} must be text`);
  if (value.length > max) throw new HttpError(400, `${field} must be at most ${max} characters`);
  return value.trim();
}

async function nodeInput(env: Bindings, raw: Record<string, unknown>, existing?: StoredNode): Promise<Omit<StoredNode, "id" | "createdAt" | "updatedAt">> {
  const name = text(raw.name, "Name", 80) ?? existing?.name ?? "";
  if (!name) throw new HttpError(400, "Enter a node name");
  const transport = (raw.transport ?? existing?.transport ?? "https") as ProbeTransport;
  if (!["https", "vpc"].includes(transport)) throw new HttpError(400, "Transport must be https or vpc");
  const url = (text(raw.url, "Node URL", 2048) ?? existing?.url ?? "").replace(/\/?$/, "/");
  const urlError = originError(url, transport);
  if (urlError) throw new HttpError(400, urlError);
  let vpcBinding: string | undefined;
  if (transport === "vpc") {
    vpcBinding = text(raw.vpcBinding, "VPC binding", 64) ?? existing?.vpcBinding;
    if (!vpcBinding || !vpcBindings(env).includes(vpcBinding)) throw new HttpError(400, "Select a Workers VPC binding configured in this Worker");
  }
  const secretInput = text(raw.secret, "Signing secret", 512);
  if (secretInput && secretInput.length < 32) throw new HttpError(400, "The signing secret must contain at least 32 characters");
  const secret = secretInput ? await encrypt(env.ENCRYPTION_KEY, secretInput) : existing?.secret;
  if (!secret) throw new HttpError(400, "The signing secret must contain at least 32 characters");
  let accessClientId: string | undefined, accessClientSecret: string | undefined;
  if (transport === "https" && raw.clearAccess !== true) {
    const idInput = text(raw.accessClientId, "Access client ID", 512), secretValue = text(raw.accessClientSecret, "Access client secret", 1024);
    accessClientId = idInput ? await encrypt(env.ENCRYPTION_KEY, idInput) : existing?.accessClientId;
    accessClientSecret = secretValue ? await encrypt(env.ENCRYPTION_KEY, secretValue) : existing?.accessClientSecret;
    if (Boolean(accessClientId) !== Boolean(accessClientSecret)) throw new HttpError(400, "Enter both the Access client ID and secret, or neither");
    if (accessClientId && !url.startsWith("https:")) throw new HttpError(400, "Access credentials require an HTTPS node URL");
  }
  return { name, transport, url, vpcBinding, secret, accessClientId, accessClientSecret, isDefault: existing?.isDefault };
}

async function setDefault(store: Store, nodeId: string) {
  for (const node of await storedNodes(store)) {
    const isDefault = node.id === nodeId;
    if (Boolean(node.isDefault) !== isDefault) await store.putDoc(COLLECTION, { ...node, isDefault });
  }
}

const view = (node: StoredNode, counts: Map<string, number>) => ({
  id: node.id, name: node.name, transport: node.transport, url: node.url, vpcBinding: node.vpcBinding ?? null,
  isDefault: Boolean(node.isDefault), secretConfigured: Boolean(node.secret), accessConfigured: Boolean(node.accessClientId && node.accessClientSecret),
  readOnly: false, monitorCount: counts.get(node.id) ?? 0, createdAt: node.createdAt, updatedAt: node.updatedAt,
});

export function registerProbeNodeRoutes(app: any) {
  app.get("/api/v1/settings/probe-nodes", admin, async (c: AppContext) => {
    const store = new Store(c.env), [nodes, counts] = await Promise.all([storedNodes(store), monitorCounts(c.env)]);
    const legacy = envNode(c.env), hasDefault = nodes.some(node => node.isDefault);
    const list = nodes.sort((a, b) => a.name.localeCompare(b.name)).map(node => view(node, counts));
    if (legacy) list.unshift({
      id: ENV_NODE_ID, name: legacy.name, transport: "https", url: legacy.url.origin + "/", vpcBinding: null, isDefault: !hasDefault,
      secretConfigured: true, accessConfigured: Boolean(legacy.accessClientId), readOnly: true, monitorCount: counts.get(ENV_NODE_ID) ?? 0,
      createdAt: "", updatedAt: "",
    });
    return ok(c, "Private nodes fetched successfully", { nodes: list, vpcBindings: vpcBindings(c.env) });
  });

  app.post("/api/v1/settings/probe-nodes", admin, async (c: AppContext) => {
    const store = new Store(c.env), nodes = await storedNodes(store);
    if (nodes.length >= MAX_NODES) return fail(c, `At most ${MAX_NODES} private nodes are supported`, 409);
    const raw = await body<Record<string, unknown>>(c, 16_384), value = await nodeInput(c.env, raw);
    // The first node becomes the default unless the legacy Worker-variable node is still serving that role.
    const isDefault = raw.isDefault === true || (!nodes.some(node => node.isDefault) && !envNode(c.env));
    const created = await store.putDoc(COLLECTION, { ...value, isDefault: false }) as unknown as StoredNode;
    if (isDefault) await setDefault(store, created.id);
    return ok(c, "Private node added", view({ ...created, isDefault }, new Map()));
  });

  app.put("/api/v1/settings/probe-nodes/:id", admin, async (c: AppContext) => {
    const store = new Store(c.env), existing = await storedNode(store, param(c, "id"));
    if (!existing) return fail(c, "Private node not found", 404);
    const updated = await store.putDoc(COLLECTION, { ...existing, ...(await nodeInput(c.env, await body<Record<string, unknown>>(c, 16_384), existing)), id: existing.id }) as unknown as StoredNode;
    return ok(c, "Private node updated", view(updated, await monitorCounts(c.env)));
  });

  app.delete("/api/v1/settings/probe-nodes/:id", admin, async (c: AppContext) => {
    const store = new Store(c.env), nodeId = param(c, "id"), existing = await storedNode(store, nodeId);
    if (!existing) return fail(c, "Private node not found", 404);
    const assigned = (await monitorCounts(c.env)).get(nodeId) ?? 0;
    if (assigned) return fail(c, `Reassign the ${assigned} monitor(s) using this node before deleting it`, 409);
    await store.deleteDoc(COLLECTION, nodeId);
    if (existing.isDefault && !envNode(c.env)) {
      const next = (await storedNodes(store)).sort((a, b) => a.name.localeCompare(b.name))[0];
      if (next) await setDefault(store, next.id);
    }
    return ok(c, "Private node deleted");
  });

  app.post("/api/v1/settings/probe-nodes/:id/default", admin, async (c: AppContext) => {
    const store = new Store(c.env), nodeId = param(c, "id");
    if (nodeId === ENV_NODE_ID ? !envNode(c.env) : !(await storedNode(store, nodeId))) return fail(c, "Private node not found", 404);
    await setDefault(store, nodeId);
    return ok(c, "Default private node updated");
  });

  app.post("/api/v1/settings/probe-nodes/:id/test", admin, async (c: AppContext) => {
    const store = new Store(c.env), nodeId = param(c, "id");
    if (nodeId !== ENV_NODE_ID && !(await storedNode(store, nodeId))) return fail(c, "Private node not found", 404);
    const started = Date.now();
    try {
      await callProbe(await resolveProbeNode(store, nodeId), "games", {}, 15_000);
      return ok(c, "Private node responded", { latencyMs: Date.now() - started, testedAt: nowIso() });
    } catch (error) {
      return fail(c, `Private node test failed: ${error instanceof Error ? error.message : String(error)}`, 502);
    }
  });
}
