import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceScript = path.join(root, "scripts", "configure-worker.mjs");
const sourceConfig = path.join(root, "worker", "wrangler.jsonc");

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), "checkmate-config-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(path.join(directory, "scripts"));
  await mkdir(path.join(directory, "worker"));
  const script = path.join(directory, "scripts", "configure-worker.mjs");
  const config = path.join(directory, "worker", "wrangler.jsonc");
  await Promise.all([cp(sourceScript, script), cp(sourceConfig, config)]);
  return { directory, script, config };
}

function run(fixture, args = [], environment = {}) {
  return spawnSync(process.execPath, [fixture.script, ...args], {
    cwd: fixture.directory,
    env: { PATH: process.env.PATH, ...environment },
    encoding: "utf8",
  });
}

test("local build preserves the sanitized config without private overrides", async t => {
  const current = await fixture(t);
  const before = await readFile(current.config, "utf8");
  const result = run(current);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(current.config, "utf8"), before);
  assert.equal(result.stdout.includes("private deployment override"), false);
});

test("production deploy rejects the loopback template origin", async t => {
  const current = await fixture(t);
  const before = await readFile(current.config, "utf8");
  const result = run(current, ["--require-production-origin"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /must use HTTPS outside local development/);
  assert.equal(await readFile(current.config, "utf8"), before);
});

test("production deploy requires an admin origin", async t => {
  const current = await fixture(t);
  const config = JSON.parse(await readFile(current.config, "utf8"));
  delete config.vars.CLIENT_HOST;
  await writeFile(current.config, JSON.stringify(config));
  const result = run(current, ["--require-production-origin"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /required for deployment/);
});

test("private build overrides retain existing deployment settings without logging values", async t => {
  const current = await fixture(t);
  const values = {
    CHECKMATE_D1_DATABASE_ID: "00000000-0000-4000-8000-000000000000",
    CHECKMATE_R2_BUCKET_NAME: "checkmate-test-files",
    CHECKMATE_CLIENT_HOST: "https://checkmate.workers.dev",
    CHECKMATE_PROBE_URL: "https://probe.workers.dev",
    CHECKMATE_RETENTION_DAYS: "21",
    CHECKMATE_PROBE_VPC_SERVICES: "PROBE_VPC_HOME=11111111-2222-4333-8444-555555555555, PROBE_VPC_LAB=66666666-7777-4888-9999-aaaaaaaaaaaa",
  };
  const result = run(current, ["--require-production-origin"], values);
  assert.equal(result.status, 0, result.stderr);
  const output = `${result.stdout}${result.stderr}`;
  for (const value of Object.values(values)) assert.equal(output.includes(value), false);
  const config = JSON.parse(await readFile(current.config, "utf8"));
  assert.equal(config.d1_databases[0].database_id, values.CHECKMATE_D1_DATABASE_ID);
  assert.equal(config.r2_buckets[0].bucket_name, values.CHECKMATE_R2_BUCKET_NAME);
  assert.equal(config.vars.CLIENT_HOST, values.CHECKMATE_CLIENT_HOST);
  assert.equal(config.vars.PROBE_URL, values.CHECKMATE_PROBE_URL);
  assert.equal(config.vars.RETENTION_DAYS, "21");
  assert.deepEqual(config.vpc_services, [
    { binding: "PROBE_VPC_HOME", service_id: "11111111-2222-4333-8444-555555555555" },
    { binding: "PROBE_VPC_LAB", service_id: "66666666-7777-4888-9999-aaaaaaaaaaaa" },
  ]);
});

test("invalid Workers VPC bindings fail closed", async t => {
  const current = await fixture(t);
  for (const value of ["PROBE_VPC_HOME=not-a-uuid", "OTHER=11111111-2222-4333-8444-555555555555", "PROBE_VPC_A=11111111-2222-4333-8444-555555555555,PROBE_VPC_A=11111111-2222-4333-8444-555555555555"]) {
    const result = run(current, [], { CHECKMATE_PROBE_VPC_SERVICES: value });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /CHECKMATE_PROBE_VPC_SERVICES/);
    assert.equal(result.stderr.includes("11111111"), false);
  }
});

test("invalid private values fail closed without rewriting config", async t => {
  const current = await fixture(t);
  const before = await readFile(current.config, "utf8");
  const result = run(current, [], { CHECKMATE_RETENTION_DAYS: "0" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /integer from 1 to 366/);
  assert.equal(await readFile(current.config, "utf8"), before);
});

test("production deploy rejects documentation-only domains", async t => {
  const current = await fixture(t);
  const result = run(current, ["--require-production-origin"], {
    CHECKMATE_CLIENT_HOST: "https://status.example.org",
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /local or documentation-only origin/);
});
