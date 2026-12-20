#!/usr/bin/env node
// Runtime check: boots the real Copilot runtime through the Copilot SDK with this plugin loaded and
// exercises everything that does not need a model: plugin discovery, extension dormancy, agents,
// skills, the architect_* tools, the canvas (open, actions, schema validation, close).
//
//   node scripts/runtime-check.mjs
//
// Plugin agents only load in an authenticated runtime: sign in with `copilot login` or set
// GITHUB_TOKEN. No model calls are made, so in CI the workflow's own token is enough.
//
// Environment: COPILOT_CLI_PATH (default: `copilot` on PATH) and COPILOT_SDK_DIR (default: the
// ~/.cache/copilot/pkg/<platform>/<version>/copilot-sdk matching the CLI version). Not part of `npm test`.
import { existsSync, readdirSync } from "node:fs";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_DIR = path.join(ROOT, "plugins", "architect-copilot");

/** @param {string} cli */
function findSdk(cli) {
  if (process.env.COPILOT_SDK_DIR) return process.env.COPILOT_SDK_DIR;
  const version = /(\d+\.\d+\.\d+)/.exec(execFileSync(cli, ["--version"], { encoding: "utf8" }))?.[1];
  const base = path.join(os.homedir(), ".cache", "copilot", "pkg");
  if (!existsSync(base)) throw new Error("Set COPILOT_SDK_DIR to the copilot-sdk folder of an installed Copilot CLI");
  const candidates = readdirSync(base).flatMap((platform) =>
    readdirSync(path.join(base, platform)).map((version) => ({ version, dir: path.join(base, platform, version, "copilot-sdk") })),
  );
  const found = candidates.filter((c) => existsSync(path.join(c.dir, "index.js"))).sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  if (found.length === 0) throw new Error("No copilot-sdk found; set COPILOT_SDK_DIR");
  return (found.find((c) => c.version === version) ?? found[0]).dir;
}

function findCli() {
  if (process.env.COPILOT_CLI_PATH) return process.env.COPILOT_CLI_PATH;
  return execFileSync(process.platform === "win32" ? "where" : "which", ["copilot"], { encoding: "utf8" }).split(/\r?\n/)[0].trim();
}

const CLI = findCli();
const sdk = await import(pathToFileURL(path.join(findSdk(CLI), "index.js")).href);
const { CopilotClient, approveAll } = sdk;
let failures = 0;
/**
 * @param {boolean} condition
 * @param {string} message
 * @param {unknown} [detail]
 */
function check(condition, message, detail) {
  if (condition) process.stdout.write(`ok - ${message}\n`);
  else {
    failures++;
    process.stdout.write(`not ok - ${message}${detail === undefined ? "" : `\n  ${JSON.stringify(detail).slice(0, 600)}`}\n`);
  }
}
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Minimal streamable-HTTP MCP server (JSON responses) that lists the given tool names.
 * @param {string[]} tools
 * @returns {Promise<http.Server>}
 */
function fakeMcpServer(tools) {
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const msg = body ? JSON.parse(body) : {};
    if (msg.id === undefined) return void res.writeHead(202).end();
    /** @type {unknown} */
    let result = {};
    if (msg.method === "initialize") result = { protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } };
    if (msg.method === "tools/list") result = { tools: tools.map((name) => ({ name, description: name, inputSchema: { type: "object" } })) };
    if (msg.method === "tools/call") result = { content: [{ type: "text", text: "fake" }] };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const repo = await mkdtemp(path.join(os.tmpdir(), "architect-runtime-"));
await mkdir(path.join(repo, ".git"));
const runtime = sdk.RuntimeConnection?.forSpawnedStdio ? sdk.RuntimeConnection.forSpawnedStdio({ path: CLI }) : { kind: "spawned-stdio", path: CLI };
const client = new CopilotClient({ mode: "coding-agent", runtime });
const watchdog = setTimeout(() => {
  process.stdout.write("not ok - timed out\n");
  process.exit(2);
}, 180_000);

try {
  await client.start();
  const auth = await client.getAuthStatus?.().catch(() => null);
  if (auth && auth.isAuthenticated === false) {
    throw new Error("The Copilot runtime is not authenticated, so plugin agents cannot load. Run `copilot login` or set GITHUB_TOKEN (no model calls are made; a workflow token is enough).");
  }
  const session = await client.createSession({
    workingDirectory: repo,
    plugins: { directories: [PLUGIN_DIR] },
    extensions: { enabled: true },
    canvases: { requestRenderer: true },
    permissions: { onRequest: approveAll },
  });
  const extension = async () => (await session.rpc.extensions.list()).extensions.find((/** @type {any} */ e) => /(^|:)architect-canvas$/.test(e.name));

  // Discovery and dormancy.
  for (let i = 0; i < 20 && !(await extension()); i++) await sleep(250);
  const discovered = await extension();
  check(Boolean(discovered), "architect-canvas extension is discovered from the plugin", (await session.rpc.extensions.list()).extensions);
  check(discovered?.status === "dormant", `extension is dormant until first use (status: ${discovered?.status})`, discovered);
  check(discovered?.source === "plugin" && discovered?.name === "architect-copilot:architect-canvas", "extension is attributed to the plugin", discovered);
  const canvases = await session.rpc.canvas.list();
  const declared = canvases.canvases.find((/** @type {any} */ c) => c.canvasId === "architect");
  check(Boolean(declared), "canvas 'architect' is advertised while dormant");
  check(
    JSON.stringify(declared?.actions?.map((/** @type {any} */ a) => a.name)) === JSON.stringify(["ask_questions", "show", "highlight_nodes", "get_selection", "export"]),
    "canvas actions are declared",
    declared?.actions,
  );

  // Agents and skills.
  const agents = await session.rpc.agent.list();
  const agentNames = (agents.agents ?? []).map((/** @type {any} */ a) => a.name ?? a.id);
  check(agentNames.includes("architect-copilot:architect"), "agent architect-copilot:architect is available", agentNames);
  check(agentNames.includes("architect-copilot:architect-researcher"), "agent architect-copilot:architect-researcher is available", agentNames);
  const skills = await session.rpc.skills.list().catch((/** @type {Error} */ e) => ({ error: e.message, skills: [] }));
  const skillNames = (skills.skills ?? []).map((/** @type {any} */ s) => s.name);
  for (const name of ["architecture-diagram-model", "azure-architecture", "architecture-review", "architecture-design-doc", "github-issue-intake", "publish-architecture"]) {
    check(skillNames.some((/** @type {string} */ s) => s === name || s.endsWith(`:${name}`)), `skill ${name} is loaded`, skillNames);
  }

  // Tools (the first call starts the dormant extension).
  /**
   * @param {string} name
   * @param {unknown} args
   */
  const tool = async (name, args) => {
    const result = await session.rpc.tools.execute({ name, arguments: args });
    const text = result.textResultForLlm ?? result.content ?? JSON.stringify(result);
    return { result, text: String(text), json: (() => { try { return JSON.parse(String(text)); } catch { return null; } })() };
  };
  const providers = await tool("architect_list_providers", {});
  check(providers.json?.packs?.[0]?.id === "azure", "architect_list_providers returns the Azure pack", providers.text.slice(0, 300));
  check((await extension())?.status === "running", `extension starts on first tool call (status: ${(await extension())?.status})`);
  const created = await tool("architect_create_design", { title: "Runtime check", platforms: ["azure"], source: { type: "prompt", text: "web app" } });
  const slug = created.json?.slug;
  check(slug === "runtime-check", "architect_create_design creates the design", created.text);
  const rendered = await tool("architect_render_diagram", {
    slug,
    diagram: {
      title: "Runtime check",
      nodes: [
        { id: "user", label: "User", tier: "client" },
        { id: "fd", label: "Front Door", provider: "azure", iconId: "front-door", service: "Azure Front Door", tier: "edge" },
        { id: "app", label: "Web App", provider: "azure", iconId: "app-service", service: "Azure App Service", tier: "compute" },
        { id: "sql", label: "Database", provider: "azure", iconId: "sql-database", service: "Azure SQL Database", tier: "data" },
      ],
      connections: [
        { from: "user", to: "fd" },
        { from: "fd", to: "app" },
        { from: "app", to: "sql" },
      ],
    },
  });
  check(rendered.json?.version === 1, "architect_render_diagram writes version 1", rendered.text);
  check(existsSync(path.join(repo, "docs", "architecture", slug, "architecture.drawio")), "architecture.drawio is written in the repo");
  const assessed = await tool("architect_assess", { slug });
  check(assessed.json?.frameworks?.[0]?.name === "Azure Well-Architected Framework", "architect_assess scores Azure WAF pillars", assessed.text.slice(0, 300));
  const sequence = await tool("architect_sequence", { slug });
  check(/sequenceDiagram/.test(sequence.json?.markdown ?? ""), "architect_sequence writes sequence.md");
  const conflict = await tool("architect_patch_diagram", { slug, baseVersion: 0, operations: [{ op: "remove_node", id: "sql" }] });
  check(/Version conflict/.test(conflict.text), "stale patches are rejected with a readable error", conflict.text);
  const designs = await tool("architect_list_designs", {});
  check(Array.isArray(designs.json) && designs.json[0]?.slug === slug, "architect_list_designs lists the design", designs.text);

  // Canvas through the agent-facing tools.
  const opened = await session.rpc.canvas.open({ canvasId: "architect", instanceId: "runtime-check", input: { slug } });
  check(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]+\/$/.test(opened.url ?? ""), "open_canvas returns a loopback URL", opened);
  check(opened.title === "Architect: Runtime check", "canvas title names the design", opened.title);
  const page = await fetch(opened.url);
  check(page.status === 200 && /frame-src https:\/\/embed\.diagrams\.net/.test(page.headers.get("content-security-policy") ?? ""), "canvas page is served with the CSP");
  const state = await (await fetch(`${opened.url}api/state`)).json();
  check(state.design?.version === 1 && state.design?.assessment?.status, "canvas state reflects the design and assessment", state.design);
  const invalid = await session.rpc.canvas.open({ canvasId: "architect", instanceId: "runtime-check-2", input: { slug: 7 } }).catch((/** @type {Error} */ e) => e);
  check(invalid instanceof Error && /not of type/.test(invalid.message), "invalid canvas input is rejected by the runtime", String(invalid));
  const asked = await session.rpc.canvas.action.invoke({
    instanceId: "runtime-check",
    actionName: "ask_questions",
    input: { slug, questions: [{ id: "rto", question: "Target RTO?", type: "choice", options: ["1 hour", "4 hours"] }] },
  });
  check(/End your turn/.test(JSON.stringify(asked)), "ask_questions shows the form and tells the agent to wait", asked);
  const highlighted = await session.rpc.canvas.action.invoke({ instanceId: "runtime-check", actionName: "highlight_nodes", input: { nodeIds: ["sql", "nope"] } });
  check(JSON.stringify(highlighted).includes('"highlighted":["sql"]'), "highlight_nodes reports known and unknown nodes", highlighted);
  const selection = await session.rpc.canvas.action.invoke({ instanceId: "runtime-check", actionName: "get_selection", input: {} }).catch((/** @type {Error} */ e) => e);
  check(selection instanceof Error && /not connected/.test(selection.message), "get_selection explains when the page is not connected", String(selection));
  const reopened = await session.rpc.canvas.open({ canvasId: "architect", instanceId: "runtime-check", input: { slug } });
  check(reopened.url === opened.url, "re-opening an instance is idempotent");
  await session.rpc.canvas.close({ instanceId: "runtime-check" });
  await sleep(300);
  const closed = await fetch(opened.url).then(() => false).catch(() => true);
  check(closed, "closing the canvas stops its server");

  // Agent tool sets, with the agents' MCP URLs pointed at local fake servers (no network needed).
  const learn = await fakeMcpServer(["microsoft_docs_search", "microsoft_docs_fetch", "microsoft_code_sample_search"]);
  const drawio = await fakeMcpServer(["search_shapes", "create_diagram"]);
  const port = (/** @type {http.Server} */ s) => /** @type {import("node:net").AddressInfo} */ (s.address()).port;
  const pluginCopy = path.join(repo, ".plugin-copy");
  await cp(PLUGIN_DIR, pluginCopy, { recursive: true });
  for (const file of ["architect.agent.md", "architect-researcher.agent.md"]) {
    const agentPath = path.join(pluginCopy, "com.github.copilot", "agents", file);
    const text = (await readFile(agentPath, "utf8"))
      .replace("https://learn.microsoft.com/api/mcp", `http://127.0.0.1:${port(learn)}/mcp`)
      .replace("https://mcp.draw.io/mcp", `http://127.0.0.1:${port(drawio)}/mcp`);
    await writeFile(agentPath, text);
  }
  /** @param {string} agent */
  const toolsFor = async (agent) => {
    const s = await client.createSession({ workingDirectory: repo, plugins: { directories: [pluginCopy] }, extensions: { enabled: true }, canvases: { requestRenderer: true }, permissions: { onRequest: approveAll } });
    await s.rpc.agent.select({ name: agent });
    /** @type {string[]} */
    let names = [];
    for (let i = 0; i < 20 && !names.some((n) => n.startsWith("microsoft-learn-")); i++) {
      await sleep(500);
      await s.rpc.tools.initializeAndValidate().catch(() => undefined);
      names = ((await s.rpc.tools.getCurrentMetadata()).tools ?? []).map((/** @type {any} */ t) => t.name);
    }
    return names;
  };
  const architectTools = await toolsFor("architect-copilot:architect");
  for (const name of ["microsoft-learn-microsoft_docs_search", "microsoft-learn-microsoft_docs_fetch", "drawio-search_shapes", "open_canvas", "invoke_canvas_action", "list_canvas_capabilities", "architect_render_diagram", "task", "skill"]) {
    check(architectTools.includes(name), `architect agent can use ${name}`, architectTools);
  }
  const researcherTools = await toolsFor("architect-copilot:architect-researcher");
  check(researcherTools.includes("microsoft-learn-microsoft_docs_search"), "researcher can search Microsoft Learn", researcherTools);
  check(!researcherTools.some((n) => n.startsWith("drawio-") || n.startsWith("architect_") || n === "bash" || n.includes("canvas")), "researcher is restricted to research tools", researcherTools);
  learn.close();
  drawio.close();

  process.stdout.write(`\n${failures === 0 ? "All runtime checks passed" : `${failures} runtime check(s) failed`}\n`);
} catch (error) {
  failures++;
  process.stdout.write(`not ok - ${error instanceof Error ? error.stack : String(error)}\n`);
} finally {
  clearTimeout(watchdog);
  await client.stop().catch(() => undefined);
  await rm(repo, { recursive: true, force: true });
  process.exit(failures === 0 ? 0 : 1);
}
