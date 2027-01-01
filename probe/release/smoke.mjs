import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { access } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

const [arch, libc] = process.argv.slice(2);
assert.equal(process.platform, "linux");
assert.equal(process.arch, { amd64: "x64", arm64: "arm64" }[arch]);
assert.equal(process.report.getReport().header.glibcVersionRuntime ? "glibc" : "musl", libc);
await access("dist/vendor/service/protos/health.proto");

const secret = randomBytes(48).toString("base64url");
const origin = "http://127.0.0.1:8080";
const target = createServer((_request, response) => response.end("probe-smoke-123"));
target.listen(0, "127.0.0.1");
await once(target, "listening");
const probe = spawn(process.execPath, ["dist/index.js"], {
  env: { ...process.env, HOST: "127.0.0.1", PORT: "8080", NODE_ENV: "production", PROBE_SECRET: secret },
  stdio: "inherit",
});
const exited = once(probe, "exit");
try {
  let live;
  for (let attempt = 0; attempt < 100 && probe.exitCode === null; attempt++) {
    live = await fetch(`${origin}/livez`, { signal: AbortSignal.timeout(1000) }).catch(() => undefined);
    if (live?.ok) break;
    await delay(100);
  }
  assert.equal(live?.status, 200, "Packaged probe did not become ready");
  assert.deepEqual(await live.json(), { status: "ok" });

  const body = JSON.stringify({
    monitor: {
      id: "smoke", teamId: "smoke", type: "http", url: `http://127.0.0.1:${target.address().port}`,
      useAdvancedMatching: true, matchMethod: "regex", expectedValue: "^probe-smoke-[0-9]+$",
    },
  });
  const timestamp = String(Date.now());
  const nonce = randomBytes(18).toString("base64url");
  const signature = createHmac("sha256", secret).update(`${timestamp}.${nonce}.${body}`).digest("base64url");
  const check = await fetch(`${origin}/v1/check`, {
    method: "POST", body, signal: AbortSignal.timeout(10_000),
    headers: {
      "content-type": "application/json",
      "x-checkmate-timestamp": timestamp,
      "x-checkmate-nonce": nonce,
      "x-checkmate-signature": signature,
    },
  });
  assert.equal(check.status, 200);
  const result = await check.json();
  assert.equal(result.status, true, result.message);
  assert.equal(result.code, 200);
  console.log(`Verified linux/${arch} (${libc}): /livez and signed RE2 HTTP check`);
} finally {
  target.close();
  probe.kill("SIGKILL");
  await exited;
}
