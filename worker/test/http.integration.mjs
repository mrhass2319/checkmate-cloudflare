import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const wrangler = path.join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const jwtSecret = "integration-only-jwt-secret-0123456789abcdef0123456789abcdef";
const encryptionKey = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
const probeSecret = "integration-only-probe-secret-0123456789abcdef0123456789";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env: { ...process.env, CI: "true" }, ...options });
    let output = "";
    child.stdout.on("data", chunk => { output += chunk; });
    child.stderr.on("data", chunk => { output += chunk; });
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolve(output) : reject(new Error(`Command exited ${code}: ${output.slice(-8000)}`)));
  });
}
const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const close = server => new Promise(resolve => server.close(() => resolve()));

// Minimal SMTP sink that accepts any AUTH and records each DATA payload.
function smtpSink() {
  const messages = [];
  const server = net.createServer(socket => {
    let buffer = "", data = null;
    socket.write("220 sink ESMTP\r\n");
    socket.on("data", chunk => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 2);
        if (data !== null) {
          if (line === ".") { messages.push(data.join("\r\n")); data = null; socket.write("250 queued\r\n"); }
          else data.push(line.startsWith("..") ? line.slice(1) : line);
          continue;
        }
        const command = line.slice(0, 4).toUpperCase();
        if (command === "EHLO") socket.write("250-sink\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n");
        else if (command === "AUTH") socket.write("235 ok\r\n");
        else if (command === "DATA") { data = []; socket.write("354 go\r\n"); }
        else if (command === "QUIT") { socket.end("221 bye\r\n"); }
        else socket.write("250 ok\r\n");
      }
    });
  });
  return { server, messages };
}
const decodeMail = raw => {
  const unfolded = raw.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
  const base64 = [...raw.matchAll(/\r\n\r\n([A-Za-z0-9+/=\r\n]{40,})(?:\r\n--|$)/g)].map(match => Buffer.from(match[1].replace(/\r\n/g, ""), "base64").toString("utf8"));
  return [unfolded, ...base64].join("\n");
};

test("Worker HTTP API with real local D1 and R2", { timeout: 180_000 }, async t => {
  const state = await mkdtemp(path.join(root, ".integration-state-"));
  const target = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  const targetPort = await listen(target);
  const port = 18000 + process.pid % 1000;
  const base = `http://127.0.0.1:${port}`;
  let worker, probe, logs = "";
  try {
    await run("npm", ["--prefix", "probe", "run", "build"]);
    const { createProbeServer } = await import(pathToFileURL(path.join(root, "probe", "dist", "index.js")).href);
    probe = createProbeServer(probeSecret);
    const probePort = await listen(probe);
    await run(process.execPath, [wrangler, "d1", "migrations", "apply", "checkmate", "--local", "--config", "worker/wrangler.jsonc", "--persist-to", state]);
    worker = spawn(process.execPath, [wrangler, "dev", "--config", "worker/wrangler.jsonc", "--port", String(port), "--persist-to", state, "--var", `JWT_SECRET:${jwtSecret}`, "--var", `ENCRYPTION_KEY:${encryptionKey}`, "--var", `CLIENT_HOST:${base}`, "--var", `PROBE_URL:http://127.0.0.1:${probePort}`, "--var", `PROBE_SECRET:${probeSecret}`, "--test-scheduled"], { cwd: root, env: { ...process.env, CI: "true" }, stdio: ["ignore", "pipe", "pipe"] });
    worker.stdout.on("data", chunk => { logs += chunk; });
    worker.stderr.on("data", chunk => { logs += chunk; });
    let ready = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      try { if ((await fetch(`${base}/livez`)).ok) { ready = true; break; } } catch { /* startup */ }
      if (worker.exitCode !== null) break;
      await sleep(500);
    }
    assert.ok(ready, `Worker did not start: ${logs.slice(-8000)}`);

    const request = async (method, route, body, token) => {
      const response = await fetch(`${base}${route}`, { method, headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await response.text();
      let data; try { data = JSON.parse(text); } catch { data = text; }
      return { status: response.status, data, headers: response.headers };
    };
    let token, monitorId, nodeMonitorId, pageUrl;
    const email = `admin-${randomUUID()}@example.com`;

    await t.test("secure bootstrap and authentication", async () => {
      const before = await request("GET", "/api/v1/auth/users/superadmin");
      assert.equal(before.status, 200); assert.equal(before.data.data, false);
      const registered = await request("POST", "/api/v1/auth/register", { user: { email, password: "IntegrationPass9", firstName: "Test", lastName: "Admin" } });
      assert.equal(registered.status, 201, JSON.stringify(registered.data));
      token = registered.data.data.token;
      assert.ok(token);
      assert.equal((await request("GET", "/api/v1/monitors/team")).status, 401);
      assert.equal((await request("POST", "/api/v1/auth/register", { user: { email: `other-${randomUUID()}@example.com`, password: "IntegrationPass9" } })).status, 403);
      const login = await request("POST", "/api/v1/auth/login", { email, password: "IntegrationPass9" });
      assert.equal(login.status, 200); assert.ok(login.data.data.token);
      assert.equal((await request("POST", "/api/v1/auth/login", { email, password: "WrongPassword9" })).status, 401);
    });

    await t.test("password recovery responds uniformly when email is not configured", async () => {
      const recover = (address) => request("POST", "/api/v1/auth/recovery/request", { email: address });
      const existing = await recover(email);
      const missing = await recover("missing@example.net");
      assert.equal(existing.status, 200);
      assert.equal(missing.status, 200);
      assert.deepEqual(existing.data, missing.data);
    });

    await t.test("monitor lifecycle and secret preservation", async () => {
      const created = await request("POST", "/api/v1/monitors", { name: "Local target", type: "http", url: `http://127.0.0.1:${targetPort}/health`, interval: 60000, secret: "private-token" }, token);
      assert.equal(created.status, 200, JSON.stringify(created.data));
      monitorId = created.data.data.id;
      assert.equal(created.data.data.secretSet, true);
      assert.equal(JSON.stringify(created.data).includes("private-token"), false);
      const edited = await request("PATCH", `/api/v1/monitors/${monitorId}`, { name: "Local target edited", secret: "" }, token);
      assert.equal(edited.status, 200, JSON.stringify(edited.data)); assert.equal(edited.data.data.secretSet, true);
      const flushed = await request("POST", "/api/v1/queue/flush", {}, token);
      assert.equal(flushed.status, 200, JSON.stringify(flushed.data));
      const checks = await request("GET", `/api/v1/checks/${monitorId}`, undefined, token);
      assert.equal(checks.status, 200); assert.ok(checks.data.data.checksCount >= 1, JSON.stringify(checks.data));
      const latest = checks.data.data.checks[0];
      assert.equal(latest.status, true, JSON.stringify(latest));
      assert.equal(latest.executionLocation, "worker");
    });

    await t.test("private node executes selected checks and shares check history", async () => {
      const created = await request("POST", "/api/v1/monitors", { name: "Private node target", type: "http", url: `http://127.0.0.1:${targetPort}/private`, interval: 60000, executionLocation: "node" }, token);
      assert.equal(created.status, 200, JSON.stringify(created.data));
      nodeMonitorId = created.data.data.id;
      assert.equal(created.data.data.executionLocation, "node");
      assert.equal((await request("POST", "/api/v1/queue/flush", {}, token)).status, 200);
      const checks = await request("GET", `/api/v1/checks/${nodeMonitorId}`, undefined, token);
      assert.equal(checks.status, 200); assert.ok(checks.data.data.checksCount >= 1, JSON.stringify(checks.data));
      const latest = checks.data.data.checks[0];
      assert.equal(latest.status, true, JSON.stringify(latest));
      assert.equal(latest.executionLocation, "node");
      const switched = await request("PATCH", `/api/v1/monitors/${nodeMonitorId}`, { executionLocation: "worker" }, token);
      assert.equal(switched.status, 200); assert.equal(switched.data.data.executionLocation, "worker");
      const regex = await request("POST", "/api/v1/monitors", { name: "Worker regex", type: "http", url: `http://127.0.0.1:${targetPort}/regex`, interval: 60000, executionLocation: "worker", useAdvancedMatching: true, matchMethod: "regex", expectedValue: "ok" }, token);
      assert.equal(regex.status, 200); assert.equal(regex.data.data.executionLocation, "worker");
      const forced = await request("PATCH", `/api/v1/monitors/${regex.data.data.id}`, { ignoreTlsErrors: true }, token);
      assert.equal(forced.status, 200); assert.equal(forced.data.data.executionLocation, "node");
    });

    await t.test("private nodes are managed in D1 with write-only secrets alongside the legacy node", async () => {
      const listed = await request("GET", "/api/v1/settings/probe-nodes", undefined, token);
      assert.equal(listed.status, 200);
      assert.deepEqual(listed.data.data.vpcBindings, []);
      const legacy = listed.data.data.nodes.find(node => node.id === "env");
      assert.equal(legacy.readOnly, true); assert.equal(legacy.isDefault, true);
      assert.equal((await request("GET", "/api/v1/settings/probe-nodes")).status, 401);
      const origin = `http://127.0.0.1:${probePort}`;
      assert.equal((await request("POST", "/api/v1/settings/probe-nodes", { name: "Short", url: origin, secret: "too-short" }, token)).status, 400);
      assert.equal((await request("POST", "/api/v1/settings/probe-nodes", { name: "Remote HTTP", url: "http://probe.example.com", secret: probeSecret }, token)).status, 400);
      assert.equal((await request("POST", "/api/v1/settings/probe-nodes", { name: "VPC", transport: "vpc", url: origin, vpcBinding: "PROBE_VPC_NONE", secret: probeSecret }, token)).status, 400);
      const created = await request("POST", "/api/v1/settings/probe-nodes", { name: "Lab node", url: origin, secret: probeSecret }, token);
      assert.equal(created.status, 200, JSON.stringify(created.data));
      const node = created.data.data;
      assert.equal(node.isDefault, false); assert.equal(node.secretConfigured, true); assert.equal("secret" in node, false);
      assert.ok(!JSON.stringify((await request("GET", "/api/v1/settings/probe-nodes", undefined, token)).data).includes(probeSecret));
      const tested = await request("POST", `/api/v1/settings/probe-nodes/${node.id}/test`, {}, token);
      assert.equal(tested.status, 200, JSON.stringify(tested.data)); assert.equal(typeof tested.data.data.latencyMs, "number");
      const wrong = await request("POST", "/api/v1/settings/probe-nodes", { name: "Wrong secret", url: origin, secret: "w".repeat(40) }, token);
      assert.equal((await request("POST", `/api/v1/settings/probe-nodes/${wrong.data.data.id}/test`, {}, token)).status, 502);
      assert.equal((await request("DELETE", `/api/v1/settings/probe-nodes/${wrong.data.data.id}`, undefined, token)).status, 200);
      assert.equal((await request("PUT", `/api/v1/settings/probe-nodes/${node.id}`, { name: "Lab node A" }, token)).status, 200);
      assert.equal((await request("POST", `/api/v1/settings/probe-nodes/${node.id}/test`, {}, token)).status, 200);
      assert.equal((await request("POST", "/api/v1/monitors", { name: "Ghost node", type: "http", url: `http://127.0.0.1:${targetPort}/private`, executionLocation: "node", probeNodeId: "missing" }, token)).status, 400);
      const monitor = await request("POST", "/api/v1/monitors", { name: "Lab target", type: "http", url: `http://127.0.0.1:${targetPort}/private`, interval: 60000, executionLocation: "node", probeNodeId: node.id }, token);
      assert.equal(monitor.status, 200, JSON.stringify(monitor.data)); assert.equal(monitor.data.data.probeNodeId, node.id);
      assert.equal((await request("POST", "/api/v1/queue/flush", {}, token)).status, 200);
      const checks = await request("GET", `/api/v1/checks/${monitor.data.data.id}`, undefined, token);
      assert.equal(checks.data.data.checks[0]?.status, true, JSON.stringify(checks.data));
      assert.equal((await request("DELETE", `/api/v1/settings/probe-nodes/${node.id}`, undefined, token)).status, 409);
      assert.equal((await request("POST", `/api/v1/settings/probe-nodes/${node.id}/default`, {}, token)).status, 200);
      const after = (await request("GET", "/api/v1/settings/probe-nodes", undefined, token)).data.data.nodes;
      assert.equal(after.find(item => item.id === node.id).isDefault, true); assert.equal(after.find(item => item.id === "env").isDefault, false);
      assert.equal(after.find(item => item.id === node.id).monitorCount, 1);
      assert.equal((await request("POST", "/api/v1/settings/probe-nodes/env/default", {}, token)).status, 200);
      assert.equal((await request("DELETE", `/api/v1/monitors/${monitor.data.data.id}`, undefined, token)).status, 200);
      assert.equal((await request("DELETE", `/api/v1/settings/probe-nodes/${node.id}`, undefined, token)).status, 200);
    });

    await t.test("notification credentials are write-only", async () => {
      const created = await request("POST", "/api/v1/notifications", { notificationName: "Telegram test", type: "telegram", address: "123456", accessToken: "telegram-secret" }, token);
      assert.equal(created.status, 200, JSON.stringify(created.data));
      const id = created.data.data.id;
      assert.equal(created.data.data.accessTokenSet, true);
      assert.equal(JSON.stringify(created.data).includes("telegram-secret"), false);
      const updated = await request("PATCH", `/api/v1/notifications/${id}`, { notificationName: "Telegram renamed", type: "telegram", address: "123456", accessToken: "" }, token);
      assert.equal(updated.status, 200); assert.equal(updated.data.data.accessTokenSet, true);
      assert.equal(JSON.stringify(updated.data).includes("telegram-secret"), false);
    });

    await t.test("public protocol monitors select the Worker without changing legacy raw DNS routing", async () => {
      const create = (monitor) => request("POST", "/api/v1/monitors", { name: "Protocol routing", isActive: false, ...monitor }, token);
      const doh = await create({ type: "dns", url: "example.net", dnsRecordType: "A" });
      assert.equal(doh.status, 200);
      assert.equal(doh.data.data.executionLocation, "worker");
      const rawDns = await create({ type: "dns", url: "example.net", dnsRecordType: "A", dnsServer: "1.1.1.1" });
      assert.equal(rawDns.status, 200);
      assert.equal(rawDns.data.data.executionLocation, "node");
      const tcp = await create({ type: "port", url: "example.net", port: 443 });
      assert.equal(tcp.status, 200);
      assert.equal(tcp.data.data.executionLocation, "worker");
      assert.equal((await create({ type: "port", url: "example.net", port: 25 })).status, 400);
      const grpc = await create({ type: "grpc", url: "https://example.net", port: 443 });
      assert.equal(grpc.status, 200);
      assert.equal(grpc.data.data.executionLocation, "worker");
      assert.equal((await create({ type: "ping", url: "example.net", executionLocation: "worker" })).status, 400);
    });

    await t.test("email settings keep credentials write-only and reject unsupported delivery before connecting", async () => {
      const settings = { systemEmailTransport: "smtp", systemEmailHost: "smtp.example.com", systemEmailAddress: "sender@example.com" };
      assert.equal((await request("PATCH", "/api/v1/settings", settings)).status, 401);
      assert.equal((await request("PATCH", "/api/v1/settings", { ...settings, systemEmailPort: 25 }, token)).status, 400);
      const saved = await request("PATCH", "/api/v1/settings", { ...settings, systemEmailPort: 587, systemEmailPassword: "integration-only-mail-secret" }, token);
      assert.equal(saved.status, 200);
      for (const result of [saved, await request("GET", "/api/v1/settings", undefined, token)]) {
        assert.equal(result.data.data.emailPasswordSet, true);
        assert.equal("systemEmailPassword" in result.data.data.settings, false);
      }
      const invalid = await request("POST", "/api/v1/settings/test-email", { to: "invalid-address" }, token);
      assert.equal(invalid.status, 400);
      const stale = await request("POST", "/api/v1/settings/test-email", { to: email, systemEmailTransport: "resend" }, token);
      assert.equal(stale.status, 400);
      assert.match(stale.data.msg, /API key is required/);
      const switched = await request("PATCH", "/api/v1/settings", { systemEmailTransport: "resend" }, token);
      assert.equal(switched.status, 200);
      assert.equal(switched.data.data.emailPasswordSet, false);
    });

    await t.test("published status pages, custom hostnames, and strict incident dates", async () => {
      const customDomain = `status-${randomUUID().slice(0, 8)}.example.com`;
      const alphaTag = await request("POST", "/api/v1/tags", { name: "Alpha services", color: "#4169E1" }, token);
      const betaTag = await request("POST", "/api/v1/tags", { name: "Beta services", color: "#22C55E" }, token);
      assert.equal(alphaTag.status, 200, JSON.stringify(alphaTag.data));
      assert.equal(betaTag.status, 200, JSON.stringify(betaTag.data));
      const alphaTagId = alphaTag.data.data.id, betaTagId = betaTag.data.data.id;
      assert.equal((await request("PATCH", `/api/v1/monitors/${monitorId}`, { tags: [alphaTagId] }, token)).status, 200);
      assert.equal((await request("PATCH", `/api/v1/monitors/${nodeMonitorId}`, { tags: [betaTagId] }, token)).status, 200);
      const created = await request("POST", "/api/v1/status-page", { companyName: "Integration", url: `status-${randomUUID().slice(0, 8)}`, customDomain, monitors: [monitorId, nodeMonitorId], type: ["uptime"], isPublished: true, showCharts: true, showUptimePercentage: true, showAdminLoginLink: false, showInfrastructure: false, timezone: "Etc/UTC", theme: "refined", themeMode: "auto", groupMonitorsByTag: true, tagGroupOrder: [betaTagId, alphaTagId], hiddenTagIds: [], showMonitorsInAllTagGroups: false, untaggedGroupPosition: "last" }, token);
      assert.equal(created.status, 201, JSON.stringify(created.data));
      pageUrl = created.data.data.url;
      assert.equal(created.data.data.customDomain, customDomain);
      const publicPage = await request("GET", `/api/v1/status-page/${pageUrl}`);
      assert.equal(publicPage.status, 200, JSON.stringify(publicPage.data)); assert.equal(publicPage.data.data.monitors.length, 2);
      for (const authorization of ["Bearer", "Bearer not-a-token"]) {
        const anonymous = await fetch(`${base}/api/v1/status-page/${pageUrl}`, { headers: { Authorization: authorization } });
        assert.equal(anonymous.status, 200, `logged-out clients must still see published pages (${authorization})`);
      }
      assert.deepEqual(publicPage.data.data.monitors.map(monitor => monitor.id).sort(), [monitorId, nodeMonitorId].sort());
      assert.deepEqual(publicPage.data.data.monitorGroups, [
        { id: betaTagId, name: "Beta services", color: "#22C55E", monitorIds: [nodeMonitorId] },
        { id: alphaTagId, name: "Alpha services", color: "#4169E1", monitorIds: [monitorId] },
      ]);
      const resolved = await request("GET", `/api/v1/status-page/resolve?domain=${customDomain}`);
      assert.equal(resolved.status, 200, JSON.stringify(resolved.data));
      assert.equal(resolved.data.data.statusPage.url, pageUrl);
      assert.deepEqual(resolved.data.data.monitorGroups, publicPage.data.data.monitorGroups);
      assert.equal((await request("GET", `/api/v1/status-page/resolve?domain=unconfigured.example.com`)).status, 404);
      assert.equal((await request("GET", `/api/v1/status-page/${pageUrl}/incidents/${monitorId}?date=2026-02-30`)).status, 400);
      assert.equal((await request("GET", `/api/v1/status-page/${pageUrl}/incidents/${monitorId}?date=2026-02-28`)).status, 200);
    });

    await t.test("status-page email subscriptions use double opt-in, queued delivery and one-click unsubscribe", async () => {
      const sink = smtpSink(), smtpPort = await listen(sink.server);
      try {
        const mail = { systemEmailTransport: "probe", systemEmailHost: "127.0.0.1", systemEmailPort: smtpPort, systemEmailAddress: "status@example.com", systemEmailIgnoreTLS: true, systemEmailSecure: false, systemEmailPassword: "integration-only-sink-secret" };
        assert.equal((await request("PATCH", "/api/v1/settings", mail, token)).status, 200);
        const page = (await request("GET", "/api/v1/status-page/team", undefined, token)).data.data.find(item => item.url === pageUrl);
        assert.equal((await request("POST", `/api/v1/status-page/${pageUrl}/subscribe`, { email: "reader@example.com" })).status, 404);
        assert.equal((await request("PUT", `/api/v1/status-page/${page.id}`, { subscriptionsEnabled: true }, token)).status, 200);
        assert.equal((await request("GET", `/api/v1/status-page/${pageUrl}`)).data.data.statusPage.subscriptionsAvailable, true);
        assert.equal((await request("POST", `/api/v1/status-page/${pageUrl}/subscribe`, { email: "not-an-address" })).status, 400);
        assert.equal((await request("POST", `/api/v1/status-page/${pageUrl}/subscribe`, { email: "bot@example.com", website: "spam" })).status, 200);
        const subscribed = await request("POST", `/api/v1/status-page/${pageUrl}/subscribe`, { email: "Reader@Example.com" });
        assert.equal(subscribed.status, 200, JSON.stringify(subscribed.data));
        assert.equal(sink.messages.length, 1);
        const confirmation = decodeMail(sink.messages[0]);
        assert.match(confirmation, /multipart\/alternative/);
        const confirmToken = decodeURIComponent(/status-subscription\/confirm\?token=([A-Za-z0-9._%-]+)/.exec(confirmation)?.[1] ?? "");
        assert.ok(confirmToken, "confirmation link missing");
        assert.equal((await request("POST", "/api/v1/status-page-subscriptions/confirm", { token: `${confirmToken.slice(0, -2)}AA` })).status, 400);
        const confirmed = await request("POST", "/api/v1/status-page-subscriptions/confirm", { token: confirmToken });
        assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data)); assert.equal(confirmed.data.data.url, pageUrl);
        assert.equal((await request("POST", `/api/v1/status-page/${pageUrl}/subscribe`, { email: "reader@example.com" })).status, 200);
        assert.equal(sink.messages.length, 1, "confirmed subscribers must not receive another confirmation");
        let list = await request("GET", `/api/v1/status-page/${page.id}/subscribers`, undefined, token);
        assert.equal(list.status, 200); assert.equal(list.data.data.confirmed, 1); assert.equal(list.data.data.subscribers[0].email, "reader@example.com");

        const start = new Date(Date.now() + 86_400_000), end = new Date(start.getTime() + 3_600_000);
        assert.equal((await request("POST", "/api/v1/maintenance-window", { name: "Database <upgrade>", monitorIds: [monitorId], start, end }, token)).status, 200);
        assert.equal((await fetch(`${base}/cdn-cgi/handler/scheduled?cron=*+*+*+*+*`)).status, 200);
        for (let attempt = 0; attempt < 60 && sink.messages.length < 2; attempt++) await sleep(250);
        assert.equal(sink.messages.length, 2, logs.slice(-4000));
        const announcement = decodeMail(sink.messages[1]);
        assert.match(announcement, /Scheduled maintenance/); assert.match(announcement, /Database &lt;upgrade&gt;/);
        const rawHeaders = sink.messages[1].split("\r\n\r\n")[0].replace(/\r\n[ \t]+/g, " ");
        assert.match(rawHeaders, /List-Unsubscribe-Post: List-Unsubscribe=One-Click/);
        const oneClick = /List-Unsubscribe: <([^>]+)>/.exec(rawHeaders)?.[1];
        assert.ok(oneClick?.startsWith(`${base}/api/v1/status-page-subscriptions/unsubscribe?token=`));
        const unsubscribed = await fetch(oneClick, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" });
        assert.equal(unsubscribed.status, 200);
        list = await request("GET", `/api/v1/status-page/${page.id}/subscribers`, undefined, token);
        assert.equal(list.data.data.total, 0);
      } finally { await close(sink.server); }
    });

    await t.test("email templates can be customised, previewed, branded and test-sent by admins", async () => {
      const sink = smtpSink(), smtpPort = await listen(sink.server);
      try {
        const mail = { systemEmailTransport: "probe", systemEmailHost: "127.0.0.1", systemEmailPort: smtpPort, systemEmailAddress: "status@example.com", systemEmailIgnoreTLS: true, systemEmailSecure: false, systemEmailPassword: "integration-only-sink-secret" };
        assert.equal((await request("PATCH", "/api/v1/settings", mail, token)).status, 200);
        assert.equal((await request("GET", "/api/v1/settings/email-templates")).status, 401);
        const listed = await request("GET", "/api/v1/settings/email-templates", undefined, token);
        assert.equal(listed.status, 200);
        const reset = listed.data.data.templates.find(item => item.key === "passwordReset");
        assert.equal(reset.defaults.subject, "Reset your Checkmate password"); assert.ok(reset.placeholders.includes("firstName"));
        assert.equal((await request("PUT", "/api/v1/settings/email-templates/unknown", { subject: "x" }, token)).status, 404);
        assert.equal((await request("PUT", "/api/v1/settings/email-templates/subscriberDown", { subject: "x".repeat(201) }, token)).status, 400);

        const custom = { subject: "Heads up: {{service}}", heading: "Service notice", text: "**{{service}}** <i>is</i> down.", footer: "Acme Ops" };
        assert.equal((await request("PUT", "/api/v1/settings/email-templates/subscriberDown", custom, token)).status, 200);
        const preview = await request("POST", "/api/v1/settings/email-templates/subscriberDown/preview", { heading: "Unsaved heading" }, token);
        assert.equal(preview.status, 200);
        assert.equal(preview.data.data.subject, "Heads up: Public API");
        assert.equal((await request("POST", "/api/v1/settings/email-templates/subscriberDown/preview", { subject: "" }, token)).data.data.subject, "[Acme Cloud] Public API is experiencing an outage");
        assert.match(preview.data.data.html, /Unsaved heading/);

        const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
        const form = new FormData(); form.set("logo", new Blob([png], { type: "image/png" }), "logo.png");
        const uploaded = await fetch(`${base}/api/v1/settings/email-templates/subscriberDown/logo`, { method: "PUT", headers: { Authorization: `Bearer ${token}` }, body: form });
        const logoUrl = (await uploaded.json()).data.logoUrl;
        assert.equal(uploaded.status, 200); assert.ok(logoUrl.startsWith(`${base}/api/v1/email-templates/subscriberDown/logo?v=`));
        const fake = new FormData(); fake.set("logo", new Blob(["<svg/>"], { type: "image/png" }), "logo.png");
        assert.equal((await fetch(`${base}/api/v1/settings/email-templates/test/logo`, { method: "PUT", headers: { Authorization: `Bearer ${token}` }, body: fake })).status, 400);
        const logo = await fetch(logoUrl);
        assert.equal(logo.status, 200); assert.equal(logo.headers.get("content-type"), "image/png");
        assert.equal(logo.headers.get("cross-origin-resource-policy"), "cross-origin");
        assert.deepEqual(Buffer.from(await logo.arrayBuffer()), png);

        const sent = await request("POST", "/api/v1/settings/email-templates/subscriberDown/test", { to: "ops@example.com" }, token);
        assert.equal(sent.status, 200, JSON.stringify(sent.data));
        assert.equal(sink.messages.length, 1);
        const message = decodeMail(sink.messages[0]);
        assert.match(message, /Subject: \[Test\] Heads up: Public API/);
        assert.match(message, /<strong>Public API<\/strong> &lt;i&gt;is&lt;\/i&gt; down\./);
        assert.ok(message.includes(logoUrl.replace(/&/g, "&amp;")), "template logo missing from email");
        assert.match(message, /Acme Ops/);

        assert.equal((await request("DELETE", "/api/v1/settings/email-templates/subscriberDown", undefined, token)).status, 200);
        assert.equal((await fetch(logoUrl)).status, 404);
        const after = (await request("GET", "/api/v1/settings/email-templates", undefined, token)).data.data.templates.find(item => item.key === "subscriberDown");
        assert.equal(after.custom.subject, ""); assert.equal(after.logoUrl, null);
      } finally { await close(sink.server); }
    });

    await t.test("heartbeat auto-creation and ping", async () => {
      const rotated = await request("POST", "/api/v1/teams/heartbeat-key", {}, token);
      assert.equal(rotated.status, 200, JSON.stringify(rotated.data));
      const key = rotated.data.data.heartbeatKey;
      const heartbeat = await request("GET", `/api/v1/heartbeat/${key}/integration-job?create=true&interval=60000`);
      assert.equal(heartbeat.status, 200, JSON.stringify(heartbeat.data)); assert.equal(heartbeat.data.data.received, true);
      const monitors = await request("GET", "/api/v1/monitors/team?type=heartbeat", undefined, token);
      assert.equal(monitors.status, 200); assert.equal(monitors.data.data.length, 1);
      assert.equal((await request("GET", `/api/v1/heartbeat/${key}/integration-job/fail`)).status, 200);
    });

    await t.test("invitations are single-use and user roles are enforced", async () => {
      const invitedEmail = `user-${randomUUID()}@example.com`;
      const invite = await request("POST", "/api/v1/invite", { email: invitedEmail, role: ["user"] }, token);
      assert.equal(invite.status, 200, JSON.stringify(invite.data));
      const registration = () => request("POST", "/api/v1/auth/register", { token: invite.data.data.token, user: { email: invitedEmail, password: "IntegrationPass9", firstName: "Invited" } });
      const [first, second] = await Promise.all([registration(), registration()]);
      assert.deepEqual([first.status, second.status].sort(), [201, 409], JSON.stringify([first.data, second.data]));
      const userToken = (first.status === 201 ? first : second).data.data.token;
      assert.equal((await request("POST", "/api/v1/monitors", { name: "Forbidden", type: "http", url: "https://example.com", interval: 60000 }, userToken)).status, 403);
    });

    await t.test("monitor deletion cleans status-page membership", async () => {
      assert.equal((await request("DELETE", `/api/v1/monitors/${monitorId}`, undefined, token)).status, 200);
      let publicPage = await request("GET", `/api/v1/status-page/${pageUrl}`);
      assert.equal(publicPage.status, 200); assert.equal(publicPage.data.data.monitors.length, 1);
      assert.equal(publicPage.data.data.monitors[0].id, nodeMonitorId);
      assert.deepEqual(publicPage.data.data.monitorGroups.map(group => group.monitorIds), [[nodeMonitorId]]);
      assert.equal((await request("DELETE", `/api/v1/monitors/${nodeMonitorId}`, undefined, token)).status, 200);
      publicPage = await request("GET", `/api/v1/status-page/${pageUrl}`);
      assert.equal(publicPage.status, 200); assert.equal(publicPage.data.data.monitors.length, 0);
      assert.deepEqual(publicPage.data.data.monitorGroups, []);
    });

    await t.test("static assets and security headers", async () => {
      const page = await fetch(`${base}/`); assert.equal(page.status, 200);
      assert.match(await page.text(), /<div id="root"><\/div>/);
      assert.equal(page.headers.get("x-content-type-options"), "nosniff");
      assert.match(page.headers.get("content-security-policy") || "", /default-src 'self'/);
      const adminConfig = await fetch(`${base}/config.js`);
      assert.equal(adminConfig.status, 200);
      assert.match(await adminConfig.text(), new RegExp(`"clientHost":"${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
      assert.equal(adminConfig.headers.get("cache-control"), "no-store");
      const customHostConfig = await fetch(`${base}/config.js`, { headers: { Host: "status.example.com" } });
      assert.equal(customHostConfig.status, 200);
      const customHostConfigText = await customHostConfig.text();
      assert.ok(customHostConfigText.includes(`"clientHost":"${base}"`), customHostConfigText);
      assert.equal(customHostConfigText.includes('"clientHost":"https://status.example.com"'), false);
      const rejected = await fetch(`${base}/api/v1/auth/users/superadmin`, { headers: { Origin: "https://attacker.invalid" } });
      assert.equal(rejected.status, 403);
    });
  } finally {
    if (worker && worker.exitCode === null) {
      const exited = new Promise(resolve => worker.once("exit", resolve));
      worker.kill("SIGTERM");
      await Promise.race([exited, sleep(5000)]);
      if (worker.exitCode === null) worker.kill("SIGKILL");
    }
    if (probe) await close(probe);
    await close(target);
    await rm(state, { recursive: true, force: true });
    if (logs.length && process.env.KEEP_TEST_LOGS) console.log(logs);
  }
});
