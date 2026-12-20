// @ts-check
// Plugin content tests: skill frontmatter, agent frontmatter and the worked diagram examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { ROOT, importExt } from "./helpers.mjs";

const PLUGIN = path.join(ROOT, "plugins", "architect-copilot");
const { getDefaultRegistry } = await importExt("lib/providers/index.mjs");
const { normalizeDiagram } = await importExt("lib/core/model.mjs");
const { validateArchitecture } = await importExt("lib/core/assess.mjs");
const { applyDiagramPatch } = await importExt("lib/core/patch.mjs");
const registry = getDefaultRegistry();

/**
 * Read a text file with LF line endings (Windows checkouts may have CRLF).
 * @param {string} file
 */
const readText = (file) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");

/** @param {string} text */
function frontmatter(text) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(match, "frontmatter block");
  /** @type {Record<string, string>} */
  const out = {};
  for (const line of match[1].split("\n")) {
    const kv = /^([a-z-]+):\s*(.*)$/.exec(line);
    if (kv) out[kv[1]] = kv[2];
  }
  return out;
}

const SKILLS = ["architecture-diagram-model", "azure-architecture", "architecture-review", "architecture-design-doc", "github-issue-intake", "publish-architecture"];

test("every skill has frontmatter with a matching name and a description", () => {
  const dirs = readdirSync(path.join(PLUGIN, "skills")).sort();
  assert.deepEqual(dirs, [...SKILLS].sort());
  for (const name of SKILLS) {
    const meta = frontmatter(readText(path.join(PLUGIN, "skills", name, "SKILL.md")));
    assert.equal(meta.name, name);
    assert.ok(meta.description && meta.description.length > 40, `${name} description`);
  }
});

test("agents are well formed and the researcher is restricted", () => {
  const architect = readText(path.join(PLUGIN, "com.github.copilot/agents/architect.agent.md"));
  const researcher = readText(path.join(PLUGIN, "com.github.copilot/agents/architect-researcher.agent.md"));
  assert.equal(frontmatter(architect).name, "architect");
  assert.equal(frontmatter(researcher).name, "architect-researcher");
  assert.equal(frontmatter(researcher)["user-invocable"], "false");
  assert.match(frontmatter(researcher).tools ?? "", /microsoft-learn/);
  assert.equal(frontmatter(architect).tools, undefined, "the architect keeps canvas and built-in tools");
  for (const tool of ["architect_create_design", "architect_render_diagram", "architect_patch_diagram", "architect_assess", "open_canvas", "invoke_canvas_action"]) {
    assert.ok(architect.includes(tool), `architect prompt mentions ${tool}`);
  }
  assert.match(architect, /https:\/\/learn\.microsoft\.com\/api\/mcp/);
  assert.match(architect, /https:\/\/mcp\.draw\.io\/mcp/);
  for (const skill of SKILLS) assert.ok(architect.includes(skill), `architect prompt references ${skill}`);
});

test("worked examples render without failures or unknown icons", () => {
  const md = readText(path.join(PLUGIN, "skills/architecture-diagram-model/references/examples.md"));
  const blocks = [...md.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));
  const diagrams = blocks.filter((b) => !Array.isArray(b));
  assert.equal(diagrams.length, 4);
  for (const raw of diagrams) {
    const diagram = normalizeDiagram(raw, registry);
    assert.equal(diagram.nodes.length, raw.nodes.length, `${raw.title}: no nodes dropped`);
    const result = validateArchitecture(diagram, { registry });
    const problems = result.findings.filter((f) => f.status === "fail" || f.category === "Icon/service mapping" && f.status !== "pass");
    assert.deepEqual(problems, [], raw.title);
  }
  const patch = blocks.find((b) => Array.isArray(b));
  const patched = applyDiagramPatch(normalizeDiagram(diagrams[0], registry), patch, {});
  assert.ok(patched.ok, /** @type {any} */ (patched).error);
});

test("the SKILL.md diagram contract example uses real icon ids", () => {
  const skill = readText(path.join(PLUGIN, "skills/architecture-diagram-model/SKILL.md"));
  for (const [, provider, iconId] of skill.matchAll(/"provider": "(\w+)", "iconId": "([\w-]+)"/g)) {
    assert.ok(registry.findIcon(provider, iconId), `${provider}/${iconId}`);
  }
  for (const [, iconId] of skill.matchAll(/"iconId": "([\w-]+)"/g)) assert.ok(registry.findIcon(undefined, iconId), iconId);
});

test("plugin.json follows the closed Agent Plugins manifest and matches the marketplace entry", () => {
  const plugin = JSON.parse(readText(path.join(PLUGIN, "plugin.json")));
  const allowed = ["$schema", "name", "version", "description", "author", "homepage", "repository", "license", "keywords", "extensions"];
  assert.deepEqual(
    Object.keys(plugin).filter((k) => !allowed.includes(k)),
    [],
    "legacy path fields (agents, skills, hooks, mcpServers) are not allowed",
  );
  assert.match(plugin.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
  const marketplace = JSON.parse(readText(path.join(ROOT, ".github", "plugin", "marketplace.json")));
  const entry = marketplace.plugins.find((/** @type {any} */ p) => p.name === plugin.name);
  assert.ok(entry, "marketplace lists the plugin");
  assert.equal(entry.version, plugin.version, "keep plugin.json and marketplace.json versions in sync");
  assert.equal(path.resolve(ROOT, entry.source), PLUGIN);
});
