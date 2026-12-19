#!/usr/bin/env node
// Regenerate the architect-canvas extension.json from lib/app/manifest.mjs.
//   node scripts/build-manifest.mjs          write extension.json
//   node scripts/build-manifest.mjs --check  exit 1 when extension.json is out of date
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXT_DIR = path.join(ROOT, "plugins", "architect-copilot", "com.github.copilot", "extensions", "architect-canvas");
const { buildManifest } = await import(path.join(EXT_DIR, "lib", "app", "manifest.mjs"));

const target = path.join(EXT_DIR, "extension.json");
const content = `${JSON.stringify(buildManifest(), null, 2)}\n`;

if (process.argv.includes("--check")) {
  const current = await readFile(target, "utf8").catch(() => "");
  if (current !== content) {
    process.stderr.write("extension.json is out of date. Run: npm run manifest\n");
    process.exit(1);
  }
  process.stdout.write("extension.json is up to date\n");
} else {
  await writeFile(target, content);
  process.stdout.write(`Wrote ${path.relative(ROOT, target)} (${Buffer.byteLength(content)} bytes)\n`);
}
