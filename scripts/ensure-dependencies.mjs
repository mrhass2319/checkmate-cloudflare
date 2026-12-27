import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packages = [
  { directory: ".", marker: "wrangler" },
  { directory: "client", marker: "vite" },
  { directory: "worker", marker: "typescript" },
  { directory: "probe", marker: "typescript" },
];

for (const { directory, marker } of packages) {
  if (existsSync(path.join(root, directory, "node_modules", marker, "package.json"))) continue;
  console.log(`Installing locked dependencies in ${directory}…`);
  const result = spawnSync("npm", ["ci", "--prefix", directory, "--no-audit", "--no-fund"], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, CI: process.env.CI || "true" },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
