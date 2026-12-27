import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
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
    worker = spawn(process.execPath, [wrangler, "dev", "--config", "worker/wrangler.jsonc", "--port", String(port), "--persist-to", state, "--var", `JWT_SECRET:${jwtSecret}`, "--var", `ENCRYPTION_KEY:${encryptionKey}`, "--var", `CLIENT_HOST:${base}`, "--var", `PROBE_URL:http://127.0.0.1:${probePort}`, "--var", `PROBE_SECRET:${probeSecret}`], { cwd: root, env: { ...process.env, CI: "true" }, stdio: ["ignore", "pipe", "pipe"] });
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
      const forced = await request("POST", "/api/v1/monitors", { name: "Regex requires node", type: "http", url: `http://127.0.0.1:${targetPort}/regex`, interval: 60000, executionLocation: "worker", useAdvancedMatching: true, matchMethod: "regex", expectedValue: "ok" }, token);
      assert.equal(forced.status, 200); assert.equal(forced.data.data.executionLocation, "node");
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
