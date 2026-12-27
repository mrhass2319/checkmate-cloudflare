import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const skippedDirectories = new Set([".git", "node_modules", "dist", ".wrangler", "coverage"]);
const forbiddenNames = new Set([".dev.vars", ".env", ".env.production", "private-node.env", ".DS_Store", "id_rsa", "id_ed25519"]);
const credentialPatterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH )PRIVATE KEY-----/,
  /\bghp_[A-Za-z0-9]{36}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/,
  /\bAKIA[A-Z0-9]{16}\b/,
  /(?:https?:\/\/)[^\s/:@]+:[^\s/@]+@/,
];
const textExtensions = new Set([".cjs", ".css", ".csv", ".html", ".js", ".json", ".jsonc", ".md", ".mjs", ".proto", ".sql", ".svg", ".ts", ".tsx", ".txt", ".yaml", ".yml"]);
const findings = [];

async function inspect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && skippedDirectories.has(entry.name)) continue;
    const absolute = path.join(directory, entry.name);
    const relative = path.relative(root, absolute);
    if (forbiddenNames.has(entry.name) || (entry.name.startsWith(".env.") && entry.name !== ".env.example") || (entry.name.startsWith(".dev.vars.") && entry.name !== ".dev.vars.example")) {
      findings.push(`${relative}: forbidden local or credential file`);
      continue;
    }
    if (entry.isSymbolicLink()) {
      findings.push(`${relative}: symbolic links are not allowed in the release`);
      continue;
    }
    if (entry.isDirectory()) {
      await inspect(absolute);
      continue;
    }
    if (!entry.isFile()) continue;
    if (/\.(?:pem|key|p12|pfx)$/i.test(entry.name)) findings.push(`${relative}: private-key or certificate-store extension`);
    if (!textExtensions.has(path.extname(entry.name)) && !["LICENSE", "NOTICE", "Dockerfile"].includes(entry.name)) continue;
    const info = await stat(absolute);
    if (info.size > 2_000_000) continue;
    const text = await readFile(absolute, "utf8");
    for (const pattern of credentialPatterns) {
      if (pattern.test(text)) findings.push(`${relative}: credential-like content matched ${pattern}`);
    }
    if (/\/Users\/[^/\s]+\//.test(text)) findings.push(`${relative}: local absolute home-directory path`);
  }
}

await inspect(root);
if (findings.length) {
  console.error(`Release check failed:\n${findings.map(item => `- ${item}`).join("\n")}`);
  process.exit(1);
}
console.log("Release file and credential-format checks passed.");
