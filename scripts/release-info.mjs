#!/usr/bin/env node
// Release guard used by .github/workflows/release.yml.
//   node scripts/release-info.mjs v0.2.0
// Fails unless the tag is v<version> and plugin.json and the marketplace entry agree on that
// version. Prints the version and, on GitHub Actions, writes version/prerelease to GITHUB_OUTPUT.
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** @param {string} message */
function fail(message) {
  process.stderr.write(`release-info: ${message}\n`);
  process.exit(1);
}

const tag = process.argv[2] ?? process.env.GITHUB_REF_NAME ?? "";
const plugin = JSON.parse(readFileSync(path.join(ROOT, "plugins", "architect-copilot", "plugin.json"), "utf8"));
const marketplace = JSON.parse(readFileSync(path.join(ROOT, ".github", "plugin", "marketplace.json"), "utf8"));
const entry = (marketplace.plugins ?? []).find((/** @type {{ name: string }} */ p) => p.name === plugin.name);
const version = String(plugin.version ?? "");

const match = SEMVER.exec(version);
if (!match) fail(`plugin.json version "${version}" is not semver`);
if (!entry) fail(`marketplace.json has no entry for ${plugin.name}`);
if (entry.version !== version) fail(`marketplace.json version ${entry.version} does not match plugin.json version ${version}`);
if (tag !== `v${version}`) fail(`tag "${tag}" does not match plugin.json version (expected v${version})`);

const prerelease = Boolean(match[4]);
process.stdout.write(`${version}\n`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\nprerelease=${prerelease}\n`);
