// @ts-check
// Browser end-to-end check of the canvas page (opt-in; not part of `npm test`).
//
//   npm run test:e2e
//
// Uses the playwright-core dev dependency (override with PLAYWRIGHT_CORE=<folder>) and the installed
// Chrome (override with CHROME=<executable> or BROWSER_CHANNEL=msedge). Screenshots go to
// SCREENSHOTS (default: <tmp>/architect-e2e).
//
// The page runs against a real design service and canvas server. Requests to embed.diagrams.net are
// answered by a stub that implements the draw.io embed JSON protocol (configure → init → load →
// autosave / export), so the test runs offline. Set DRAWIO=real to use the real editor instead
// (needs network access; diagrams.net rejects HeadlessChrome user agents, so the UA is overridden).
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { EXT_DIR, importExt } from "../helpers.mjs";

const { DesignStore } = await importExt("lib/app/store.mjs");
const { createDesignService } = await importExt("lib/app/service.mjs");
const { CanvasHost } = await importExt("lib/app/canvas.mjs");
const { getDefaultRegistry } = await importExt("lib/providers/index.mjs");

const playwrightPath = process.env.PLAYWRIGHT_CORE ?? "playwright-core";
const { chromium } = await import(path.isAbsolute(playwrightPath) ? pathToFileURL(path.join(playwrightPath, "index.mjs")).href : playwrightPath);
const useRealDrawio = process.env.DRAWIO === "real";
const SCREENSHOTS = process.env.SCREENSHOTS ?? path.join(os.tmpdir(), "architect-e2e");

const STUB = `<!doctype html><html><body style="font:12px sans-serif">draw.io stub<pre id="log"></pre><script>
  let xml = null;
  window.loads = 0;
  window.lastLoad = null;
  window.exports = [];
  const send = (m) => parent.postMessage(JSON.stringify(m), "*");
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  addEventListener("message", (e) => {
    const msg = JSON.parse(e.data);
    if (msg.action === "configure") send({ event: "init" });
    if (msg.action === "load") { xml = msg.xml; window.loads++; window.lastLoad = msg; send({ event: "load", xml }); }
    if (msg.action === "export") {
      window.exports.push(msg);
      let data;
      if (msg.format === "json") data = { version: 1, pages: [{ cells: [{ id: "c1", vertex: true, value: "Orders API", metadata: { nodeId: "api", service: "Azure Container Apps", label: "Orders API" } }] }] };
      else if (msg.format === "png") data = PNG;
      else data = "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" content="&lt;mxfile/&gt;"/>');
      send({ event: "export", format: msg.format === "xmlsvg" ? "svg" : msg.format, data, message: msg });
    }
  });
  window.simulateEdit = (next) => { xml = next; send({ event: "autosave", xml: next }); };
  window.currentXml = () => xml;
  send({ event: "configure" });
</script></body></html>`;

const DIAGRAM = {
  title: "Orders",
  nodes: [
    { id: "user", label: "Customer", tier: "client" },
    { id: "fd", label: "Front Door", service: "Azure Front Door", tier: "edge" },
    { id: "api", label: "Orders API", service: "Azure Container Apps", tier: "compute" },
    { id: "db", label: "Orders DB", service: "Azure Cosmos DB", tier: "data" },
    { id: "kv", label: "Key Vault", service: "Azure Key Vault", tier: "security" },
  ],
  connections: [
    { from: "user", to: "fd", label: "HTTPS" },
    { from: "fd", to: "api" },
    { from: "api", to: "db" },
    { from: "api", to: "kv" },
  ],
  groups: [{ id: "vnet", label: "spoke-vnet", type: "vnet", children: ["api", "db"] }],
};

/**
 * @param {() => Promise<boolean> | boolean} predicate
 * @param {string} what
 */
async function until(predicate, what, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const root = await mkdtemp(path.join(os.tmpdir(), "architect-e2e-"));
await mkdir(path.join(root, ".git"));
await mkdir(SCREENSHOTS, { recursive: true });
const service = createDesignService(new DesignStore({ root, scratchDir: path.join(root, ".scratch") }), getDefaultRegistry());
/** @type {string[]} */
const sent = [];
const host = new CanvasHost({ webDir: path.join(EXT_DIR, "web"), log: (m) => process.stderr.write(`[canvas] ${m}\n`) });
const browser = await chromium.launch(
  process.env.CHROME ? { executablePath: process.env.CHROME, headless: true } : { channel: process.env.BROWSER_CHANNEL ?? "chrome", headless: true },
);
/** @type {string[]} */
const consoleErrors = [];
let passed = 0;
/**
 * @param {string} name
 * @param {() => Promise<void>} fn
 */
async function step(name, fn) {
  await fn();
  passed++;
  process.stdout.write(`ok - ${name}\n`);
}

try {
  const { slug } = await service.createDesign({
    title: "Orders platform",
    platforms: ["azure"],
    source: { type: "issue", repo: "acme/shop", number: 7, url: "https://github.com/acme/shop/issues/7", title: "Orders" },
  });
  await service.renderDiagram(slug, DIAGRAM);
  await service.askQuestions(slug, {
    intro: "Two gaps before I design.",
    questions: [
      { id: "scale", question: "Expected peak load?", type: "choice", options: ["< 100 rps", "100-1000 rps", "> 1000 rps"] },
      { id: "regions", question: "Regions?", type: "multi", options: ["West Europe", "North Europe", "East US"], allowOther: true },
    ],
  });
  const other = await service.createDesign({ title: "Other design" });
  await service.renderDiagram(other.slug, { title: "Other", nodes: [{ id: "solo", label: "Solo", tier: "compute" }], connections: [] });
  const session = { send: async (/** @type {{ prompt: string }} */ o) => void sent.push(o.prompt) };
  const { url } = await host.open({ instanceId: "e2e", service, session, input: { slug } });
  const instance = /** @type {any} */ (host.get("e2e"));

  const context = await browser.newContext({
    viewport: { width: 1280, height: 860 },
    userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  });
  if (!useRealDrawio) await context.route("https://embed.diagrams.net/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: STUB }));
  const page = await context.newPage();
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (error) => consoleErrors.push(String(error)));
  /** @type {string[]} */
  const notFound = [];
  page.on("response", (res) => {
    if (res.status() >= 400) notFound.push(`${res.status()} ${res.url()}`);
  });
  await page.goto(url);
  const drawio = () => page.frames().find((f) => f.url().startsWith("https://embed.diagrams.net/"));
  /**
   * Type, let the agent write a file (the store watcher pushes a `changed` event and the page
   * refreshes), then keep typing. Returns whether the same element kept focus and the full text.
   * @param {string} selector
   * @param {string} first
   * @param {string} second
   * @param {string} file artifact the "agent" writes in the design folder
   */
  const typeAcrossRefresh = async (selector, first, second, file) => {
    await page.keyboard.type(first);
    await page.evaluate((sel) => {
      const el = /** @type {HTMLElement} */ (document.querySelector(sel));
      el.dataset.probe = "original";
    }, selector);
    const refreshed = page.waitForResponse((r) => r.url().endsWith("/api/state"));
    await writeFile(path.join(root, "docs", "architecture", slug, file), `# Agent write ${Date.now()}\n`);
    await refreshed;
    await page.waitForTimeout(300);
    await page.keyboard.type(second);
    return page.evaluate((sel) => {
      const el = /** @type {HTMLInputElement | null} */ (document.querySelector(sel));
      return { sameElement: el?.dataset.probe === "original", focused: document.activeElement === el, value: el?.value };
    }, selector);
  };
  /** @param {string} expr */
  const inDrawio = (expr) => /** @type {Promise<any>} */ (drawio()?.evaluate(expr) ?? Promise.resolve(undefined));

  await step("page loads with the design, status and tabs", async () => {
    await page.waitForSelector("#status-badge:not([hidden])");
    assert.equal(await page.textContent("#status-badge"), "designed");
    assert.equal(await page.inputValue("#design-select"), slug);
    assert.equal(await page.textContent("#questions-count"), "2");
  });

  await step("draw.io editor is embedded with the protocol URL and receives the diagram", async () => {
    await until(() => Boolean(drawio()), "draw.io frame");
    const src = await page.getAttribute("#drawio", "src");
    assert.match(String(src), /^https:\/\/embed\.diagrams\.net\/\?embed=1&proto=json&spin=1&configure=1&noExitBtn=1&saveAndExit=0&noSaveBtn=1&libraries=1&libs=azure/);
    if (useRealDrawio) return;
    await until(async () => (await inDrawio("window.loads")) >= 1, "diagram load");
    const load = await inDrawio("window.lastLoad");
    assert.equal(load.autosave, 1);
    assert.match(load.xml, /^<mxfile/);
    assert.match(load.xml, /label="Orders API"/);
  });
  await page.screenshot({ path: path.join(SCREENSHOTS, "1-diagram.png") });

  await step("questions form validates and sends answers to the agent", async () => {
    await page.click('[data-tab="questions"]');
    await page.click("text=Send answers to the agent");
    await page.waitForSelector("fieldset.invalid");
    await page.check('input[name="q-scale"][value="100-1000 rps"]');
    await page.check('input[name="q-regions"][value="West Europe"]');
    await page.fill('input[name="q-regions-other"]', "Sweden Central");
    await page.screenshot({ path: path.join(SCREENSHOTS, "2-questions.png") });
    await page.click("text=Send answers to the agent");
    await until(() => sent.length === 1, "answers message");
    assert.match(sent[0], /^\[Canvas\] The user answered the clarifying questions/);
    assert.match(sent[0], /> West Europe; Sweden Central/);
    await page.waitForSelector(".answered dt");
  });

  await step("an unsent question answer keeps focus and text across state pushes and design switches", async () => {
    await service.askQuestions(slug, { questions: [{ id: "notes", question: "Anything else we should know?", type: "text" }] });
    await page.click('[data-tab="questions"]');
    await page.waitForSelector('textarea[name="q-notes"]');
    await page.click('textarea[name="q-notes"]');
    const probe = await typeAcrossRefresh('textarea[name="q-notes"]', "abc", "def", "design.md");
    assert.deepEqual(probe, { sameElement: true, focused: true, value: "abcdef" });
    // Switching to another design and back rebuilds the form; the draft is restored.
    await page.selectOption("#design-select", other.slug);
    await page.waitForSelector('textarea[name="q-notes"]', { state: "detached" });
    await page.selectOption("#design-select", slug);
    await page.waitForSelector('textarea[name="q-notes"]');
    assert.equal(await page.inputValue('textarea[name="q-notes"]'), "abcdef");
    await page.click("text=Send answers to the agent");
    await until(() => sent.some((m) => m.includes("> abcdef")), "draft answer sent");
    await page.waitForSelector('textarea[name="q-notes"]', { state: "detached" });
  });

  await step("an edit in the editor is synced to the model as a user edit", async () => {
    await page.click('[data-tab="diagram"]');
    if (useRealDrawio) return;
    const xml = String(await inDrawio("window.currentXml()"));
    await page.waitForTimeout(1600);
    await drawio()?.evaluate((next) => /** @type {any} */ (window).simulateEdit(next), xml.replace('label="Key Vault"', 'label="Secrets Vault"'));
    await until(async () => (await service.getState(slug)).version === 2, "user edit version");
    const state = await service.getState(slug);
    assert.deepEqual(state.userEdits.summary, ["Key Vault renamed to Secrets Vault"]);
    await page.waitForSelector("#banner:not([hidden])");
    assert.match(String(await page.textContent("#banner-text")), /You edited the diagram/);
    assert.equal(await page.isVisible("#btn-review"), true);
  });

  await step("an agent patch reloads the editor with the new version", async () => {
    if (useRealDrawio) return;
    const loadsBefore = await inDrawio("window.loads");
    await service.patchDiagram(slug, 2, [{ op: "add_node", node: { id: "redis", label: "Cache", service: "Azure Cache for Redis", tier: "data" } }]);
    await until(async () => (await inDrawio("window.loads")) > loadsBefore, "reload after patch");
    const load = await inDrawio("window.lastLoad");
    assert.match(load.xml, /label="Cache"/);
    await page.waitForSelector("#banner", { state: "hidden" });
  });

  await step("an edit still pending when the agent patches is rejected instead of undoing the patch", async () => {
    if (useRealDrawio) return;
    const xml = String(await inDrawio("window.currentXml()"));
    const before = await service.getState(slug);
    await page.waitForTimeout(1600);
    await drawio()?.evaluate((next) => /** @type {any} */ (window).simulateEdit(next), xml.replace('label="Front Door"', 'label="Edge"'));
    await service.patchDiagram(slug, before.version, [{ op: "add_node", node: { id: "bus", label: "Events", service: "Azure Service Bus", tier: "integration" } }]);
    await page.waitForSelector("#toast.error:not([hidden])", { timeout: 10000 });
    assert.match(String(await page.textContent("#toast")), /not saved/);
    await page.waitForTimeout(1500);
    const after = await service.getState(slug);
    assert.equal(after.version, before.version + 1, "only the agent's patch created a version");
    assert.ok(after.diagram.nodes.some((/** @type {any} */ n) => n.id === "bus"), "the agent's node is kept");
    assert.ok(after.diagram.nodes.some((/** @type {any} */ n) => n.label === "Front Door"), "the stale edit was not applied");
    assert.match((await inDrawio("window.lastLoad")).xml, /label="Events"/);
  });

  await step("back-to-back edits are both saved without false conflicts", async () => {
    if (useRealDrawio) return;
    await page.waitForSelector("#toast", { state: "hidden", timeout: 15000 });
    const before = await service.getState(slug);
    const xml = String(await inDrawio("window.currentXml()"));
    const first = xml.replace('label="Customer"', 'label="Shopper"');
    await drawio()?.evaluate((next) => /** @type {any} */ (window).simulateEdit(next), first);
    await page.waitForTimeout(820);
    await drawio()?.evaluate((next) => /** @type {any} */ (window).simulateEdit(next), first.replace('label="Orders DB"', 'label="Order Store"'));
    await until(async () => (await service.getState(slug)).diagram.nodes.some((/** @type {any} */ n) => n.label === "Order Store"), "second edit saved");
    const after = await service.getState(slug);
    assert.ok(after.diagram.nodes.some((/** @type {any} */ n) => n.label === "Shopper"));
    assert.ok(after.version >= before.version + 1);
    assert.equal(await page.isVisible("#toast.error"), false);
  });

  await step("switching designs with an edit pending saves it to the original design only", async () => {
    if (useRealDrawio) return;
    const otherBefore = await service.getState(other.slug);
    const xml = String(await inDrawio("window.currentXml()"));
    await drawio()?.evaluate((next) => /** @type {any} */ (window).simulateEdit(next), xml.replace('label="Shopper"', 'label="Buyer"'));
    await page.selectOption("#design-select", other.slug);
    await until(async () => /label="Solo"/.test((await inDrawio("window.lastLoad"))?.xml ?? ""), "other design loaded");
    await until(async () => (await service.getState(slug)).diagram.nodes.some((/** @type {any} */ n) => n.label === "Buyer"), "pending edit saved to the first design");
    const otherAfter = await service.getState(other.slug);
    assert.deepEqual(otherAfter.diagram, otherBefore.diagram, "the other design is untouched");
    assert.equal(otherAfter.version, otherBefore.version);
    await page.selectOption("#design-select", slug);
    await until(async () => /label="Buyer"/.test((await inDrawio("window.lastLoad"))?.xml ?? ""), "first design loaded again");
  });

  await step("assessment tab shows pillar scores and highlights evidence nodes", async () => {
    await service.assess(slug);
    await page.click('[data-tab="assessment"]');
    await page.waitForSelector("#assessment table");
    assert.match(String(await page.textContent("#assessment")), /Azure Well-Architected Framework/);
    assert.match(String(await page.textContent("#assessment")), /CAF: Identity and access management/);
    await page.screenshot({ path: path.join(SCREENSHOTS, "3-assessment.png"), fullPage: true });
    await page.click("#assessment .finding button.link");
    await page.waitForSelector("#banner.highlight:not([hidden])");
    if (!useRealDrawio) {
      await until(async () => /imageBorder=#e11d48/.test((await inDrawio("window.lastLoad"))?.xml ?? ""), "highlighted load");
      assert.equal((await inDrawio("window.lastLoad")).autosave, 0);
    }
    await page.click("text=Clear highlight");
    await until(async () => !(await page.isVisible("#banner.highlight")), "highlight cleared");
  });

  await step("design.md written by the agent renders sanitized markdown with Mermaid", async () => {
    const designMd = [
      "# Orders platform",
      "",
      "## Decision",
      "",
      "Use Azure Container Apps. See [WAF](https://learn.microsoft.com/azure/well-architected/).",
      "",
      '<script>window.pwned = true</script><img src=x onerror="window.pwned=true">',
      "",
      "```mermaid",
      "flowchart LR",
      "  A[Client] --> B[API]",
      "```",
    ].join("\n");
    await writeFile(path.join(root, "docs/architecture", slug, "design.md"), designMd);
    await page.click('[data-tab="design"]');
    await page.waitForSelector("#design-doc h1", { timeout: 10000 });
    await page.waitForSelector("#design-doc .mermaid-figure svg", { timeout: 15000 });
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).pwned), undefined);
    assert.equal(await page.getAttribute("#design-doc a[href^='https://learn']", "target"), "_blank");
    assert.match(String(await page.textContent("#overview")), /acme\/shop#7/);
    await page.screenshot({ path: path.join(SCREENSHOTS, "4-design.png"), fullPage: true });
  });

  await step("sequence button generates and renders sequence.md", async () => {
    await page.click('[data-tab="sequence"]');
    await page.click("#btn-sequence");
    await page.waitForSelector("#sequence-doc .mermaid-figure svg", { timeout: 15000 });
    assert.ok(existsSync(path.join(root, "docs/architecture", slug, "sequence.md")));
    await page.screenshot({ path: path.join(SCREENSHOTS, "5-sequence.png"), fullPage: true });
  });

  await step("policies can be added and saved while state pushes arrive", async () => {
    await page.click('[data-tab="policies"]');
    await page.click("#btn-add-policy");
    const rule = '#policy-rows tr:last-child [data-focus-key$=":rule"]';
    assert.equal(await page.evaluate((sel) => document.activeElement === document.querySelector(sel), rule), true, "the new rule input has focus");
    const probe = await typeAcrossRefresh(rule, "No public", " IP addresses", "design.md");
    assert.deepEqual(probe, { sameElement: true, focused: true, value: "No public IP addresses" });
    await page.fill('#policy-rows tr:last-child [data-focus-key$=":forbid"]', "public-ip");
    await page.click("#btn-save-policies");
    const file = path.join(root, "docs/architecture/policies.json");
    /** @type {any} */
    let saved = null;
    await until(async () => {
      try {
        saved = JSON.parse(await readFile(file, "utf8"));
        return saved.policies?.[0]?.rule === "No public IP addresses";
      } catch {
        return false;
      }
    }, "saved policy content");
    assert.deepEqual(saved.policies[0].check, { forbid: ["public-ip"] });
  });

  await step("policy rows keep their identity when another canvas removes a policy", async () => {
    await service.savePolicies([
      { id: "eu", category: "compliance", rule: "Data stays in the EU" },
      { id: "tls", category: "security", rule: "TLS 1.2 or later" },
      { id: "tags", category: "governance", rule: "Resources are tagged" },
    ]);
    await page.waitForSelector('[data-focus-key="id-tags:rule"]');
    await page.focus('[data-focus-key="id-tls:rule"]');
    const refreshed = page.waitForResponse((r) => r.url().endsWith("/api/state"));
    await service.savePolicies([
      { id: "tls", category: "security", rule: "TLS 1.2 or later" },
      { id: "tags", category: "governance", rule: "Resources are tagged" },
    ]);
    await refreshed;
    await page.waitForSelector('[data-focus-key="id-eu:rule"]', { state: "detached" });
    assert.equal(await page.evaluate(() => /** @type {HTMLInputElement} */ (document.activeElement).value), "TLS 1.2 or later", "focus stays on the same policy");
    await page.keyboard.press("End");
    await page.keyboard.type(" only");
    await page.click("#btn-save-policies");
    await until(async () => (await service.store.readPolicies()).some((/** @type {any} */ p) => p.rule === "TLS 1.2 or later only"), "edited the focused policy");
    assert.ok((await service.store.readPolicies()).some((/** @type {any} */ p) => p.rule === "Resources are tagged"), "the other policy is unchanged");
  });

  await step("agent canvas actions: get_selection and export round-trip through the page", async () => {
    if (useRealDrawio) return;
    const selection = await instance.invokeAction("get_selection", {});
    assert.equal(selection.nodes[0].id, "api");
    assert.equal(selection.nodes[0].label, "Orders API");
    const png = await instance.invokeAction("export", { format: "png" });
    assert.equal(png.file, `docs/architecture/${slug}/architecture.png`);
    const svg = await instance.invokeAction("export", { format: "xmlsvg" });
    assert.equal(svg.file, `docs/architecture/${slug}/architecture.drawio.svg`);
    assert.match(await readFile(path.join(root, svg.file), "utf8"), /^<svg/);
  });

  await step("a superseded diagram response never replaces the newer selection", async () => {
    if (useRealDrawio) return;
    await page.click('[data-tab="diagram"]');
    /** @type {() => void} */
    let release = () => undefined;
    const gate = new Promise((resolve) => (release = () => resolve(undefined)));
    let held = false;
    /** @param {import("playwright-core").Route} route */
    const hold = async (route) => {
      if (held) return route.continue();
      held = true;
      const response = await route.fetch();
      await gate;
      await route.fulfill({ response });
    };
    await page.route("**/api/diagram*", hold);
    try {
      await page.selectOption("#design-select", other.slug);
      await until(() => held, "held request for the other design");
      await until(async () => /label="Solo"/.test((await inDrawio("window.lastLoad"))?.xml ?? ""), "other design loaded by a newer request");
      await page.selectOption("#design-select", slug);
      await until(async () => /label="Buyer"/.test((await inDrawio("window.lastLoad"))?.xml ?? ""), "current design loaded");
      await page.waitForTimeout(1000);
      const loads = await inDrawio("window.loads");
      release();
      await page.waitForTimeout(800);
      assert.equal(await inDrawio("window.loads"), loads, "the stale response was discarded");
      assert.doesNotMatch((await inDrawio("window.lastLoad")).xml, /label="Solo"/);
      assert.equal(await page.inputValue("#design-select"), slug);
    } finally {
      release();
      await page.unroute("**/api/diagram*", hold);
    }
  });

  await step("a failed diagram fetch is retried on the next refresh", async () => {
    if (useRealDrawio) return;
    let failed = false;
    /** @param {import("playwright-core").Route} route */
    const failOnce = async (route) => {
      if (failed) return route.continue();
      failed = true;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: false, error: "simulated outage" }) });
    };
    await page.route("**/api/diagram*", failOnce);
    try {
      const before = await service.getState(slug);
      await service.patchDiagram(slug, before.version, [{ op: "add_node", node: { id: "search", label: "Search", service: "Azure AI Search", tier: "ai" } }]);
      await until(() => failed, "failed fetch");
      await page.waitForSelector("#toast.error:not([hidden])");
      await writeFile(path.join(root, "docs/architecture", slug, "design.md"), `# Retry ${Date.now()}\n`);
      await until(async () => /label="Search"/.test((await inDrawio("window.lastLoad"))?.xml ?? ""), "retried load");
    } finally {
      await page.unroute("**/api/diagram*", failOnce);
    }
  });

  await step("an edit right after a load is saved, and toolbar actions wait for pending edits", async () => {
    if (useRealDrawio) return;
    await page.waitForSelector("#toast", { state: "hidden", timeout: 15000 });
    // Inside the post-load settle window: such edits used to be dropped.
    const xml = String(await inDrawio("window.currentXml()"));
    await drawio()?.evaluate((next) => /** @type {any} */ (window).simulateEdit(next), xml.replace('label="Search"', 'label="Catalog Search"'));
    await until(async () => (await service.getState(slug)).diagram.nodes.some((/** @type {any} */ n) => n.label === "Catalog Search"), "edit in the settle window saved");
    // Fix immediately after an edit: the edit is saved first and survives the fix.
    await page.waitForTimeout(1600);
    const next = String(await inDrawio("window.currentXml()"));
    await drawio()?.evaluate((x) => /** @type {any} */ (window).simulateEdit(x), next.replace('label="Catalog Search"', 'label="Product Search"'));
    await page.click("#btn-fix");
    await until(async () => /Layout fixed/.test(String(await page.textContent("#toast"))), "fix finished");
    assert.equal(await page.isVisible("#toast.error"), false);
    const state = await service.getState(slug);
    assert.ok(state.diagram.nodes.some((/** @type {any} */ n) => n.label === "Product Search"), "the pending edit was saved before the fix");
  });

  await step("formatting-only edits right after a load are saved; identical re-serializations are not", async () => {
    if (useRealDrawio) return;
    await page.waitForSelector("#toast", { state: "hidden", timeout: 15000 });
    const before = await service.getState(slug);
    const loads = await inDrawio("window.loads");
    await service.patchDiagram(slug, before.version, [{ op: "update_node", id: "kv", node: { label: "Vault" } }]);
    await until(async () => (await inDrawio("window.loads")) > loads, "reload after patch");
    const loaded = String(await inDrawio("window.lastLoad.xml"));
    let edits = 0;
    /** @param {import("playwright-core").Request} request */
    const count = (request) => {
      if (request.url().endsWith("/api/edit")) edits++;
    };
    page.on("request", count);
    // draw.io re-serializing the loaded diagram (attribute order, whitespace) is not an edit.
    const reserialized = loaded.replace(/<mxGraphModel /, '<mxGraphModel  ').replace(/\/>/g, " />");
    await drawio()?.evaluate((x) => /** @type {any} */ (window).simulateEdit(x), reserialized);
    await page.waitForTimeout(2500);
    page.off("request", count);
    assert.equal(edits, 0, "no save for an identical diagram");
    // A style change inside the settle window is saved without a new version.
    const styled = loaded.replace(/(<mxCell id="edge-[^"]*" [^>]*style=")/, "$1strokeColor=#ff0000;");
    assert.notEqual(styled, loaded);
    await drawio()?.evaluate((x) => /** @type {any} */ (window).simulateEdit(x), styled);
    const file = path.join(root, "docs/architecture", slug, "architecture.drawio");
    await until(async () => (await readFile(file, "utf8")).includes("strokeColor=#ff0000;"), "formatting edit persisted");
    assert.equal((await service.getState(slug)).version, before.version + 1, "no version for formatting");
  });

  await step("a failed save blocks toolbar actions until it is retried successfully", async () => {
    if (useRealDrawio) return;
    await page.waitForTimeout(1600);
    let failures = 2;
    /** @param {import("playwright-core").Route} route */
    const flaky = async (route) => {
      if (failures-- > 0) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: false, error: "simulated outage" }) });
      return route.continue();
    };
    await page.route("**/api/edit", flaky);
    try {
      const before = await service.getState(slug);
      const xml = String(await inDrawio("window.currentXml()"));
      await drawio()?.evaluate((x) => /** @type {any} */ (window).simulateEdit(x), xml.replace('label="Vault"', 'label="Key Store"'));
      await until(() => failures === 1, "first save failed");
      await page.waitForSelector("#toast", { state: "hidden", timeout: 15000 });
      // Fix retries the failed save first; it fails again, so Fix does not run.
      await page.click("#btn-fix");
      await until(async () => /could not be saved/.test(String(await page.textContent("#toast"))), "fix blocked");
      assert.equal((await service.getState(slug)).version, before.version, "nothing changed");
      // The next attempt retries the save, then fixes the layout on top of it.
      await page.click("#btn-fix");
      await until(async () => /Layout fixed/.test(String(await page.textContent("#toast"))), "fix after retry");
      assert.ok((await service.getState(slug)).diagram.nodes.some((/** @type {any} */ n) => n.label === "Key Store"), "the edit survived");
    } finally {
      await page.unroute("**/api/edit", flaky);
    }
  });

  await step("approval is cancelled when the design changes while a save is pending", async () => {
    if (useRealDrawio) return;
    await page.waitForSelector("#toast", { state: "hidden", timeout: 15000 });
    await page.waitForTimeout(1600);
    /** @type {() => void} */
    let release = () => undefined;
    const gate = new Promise((resolve) => (release = () => resolve(undefined)));
    /** @param {import("playwright-core").Route} route */
    const hold = async (route) => {
      await gate;
      await route.continue();
    };
    await page.route("**/api/edit", hold);
    try {
      const statusBefore = [(await service.getState(slug)).status, (await service.getState(other.slug)).status];
      const xml = String(await inDrawio("window.currentXml()"));
      await drawio()?.evaluate((x) => /** @type {any} */ (window).simulateEdit(x), xml.replace('label="Key Store"', 'label="Key Store 2"'));
      const saving = page.waitForRequest((r) => r.url().endsWith("/api/edit"));
      await page.click("#btn-approve");
      await saving;
      await page.selectOption("#design-select", other.slug);
      await until(async () => /label="Solo"/.test((await inDrawio("window.lastLoad"))?.xml ?? ""), "other design shown");
      release();
      await until(async () => /selected design changed/.test(String(await page.textContent("#toast"))), "approval cancelled");
      assert.deepEqual([(await service.getState(slug)).status, (await service.getState(other.slug)).status], statusBefore, "nothing was approved");
    } finally {
      release();
      await page.unroute("**/api/edit", hold);
    }
    await page.selectOption("#design-select", slug);
    await until(async () => /label="Key Store 2"/.test((await inDrawio("window.lastLoad"))?.xml ?? ""), "first design shown again");
  });

  await step("older versions are read-only: no approval, no export", async () => {
    if (useRealDrawio) return;
    const png = path.join(root, "docs/architecture", slug, "architecture.png");
    const before = existsSync(png) ? await readFile(png) : null;
    const older = await page.$$eval("#version-select option", (options) => options.map((o) => /** @type {HTMLOptionElement} */ (o).value).filter(Boolean));
    await page.selectOption("#version-select", older[older.length - 1]);
    await page.waitForSelector("#version-notice:not([hidden])");
    assert.equal(await page.isDisabled("#btn-approve"), true);
    await page.click("details.menu summary");
    await page.click('[data-export="png"]');
    await page.waitForSelector("#toast.error:not([hidden])");
    assert.match(String(await page.textContent("#toast")), /older version/);
    assert.deepEqual(existsSync(png) ? await readFile(png) : null, before, "nothing was written");
    await page.click("text=Back to current");
    await page.waitForSelector("#version-notice", { state: "hidden" });
    assert.equal(await page.isDisabled("#btn-approve"), false);
  });

  await step("an agent export names its design: the canvas switches to it and clears the highlight", async () => {
    if (useRealDrawio) return;
    await instance.invokeAction("highlight_nodes", { slug, nodeIds: ["db"] });
    await page.selectOption("#design-select", other.slug);
    await until(async () => /label="Solo"/.test((await inDrawio("window.lastLoad"))?.xml ?? ""), "other design shown");
    const result = await instance.invokeAction("export", { slug, format: "svg" });
    assert.equal(result.file, `docs/architecture/${slug}/architecture.svg`);
    assert.equal(await page.inputValue("#design-select"), slug);
    const exported = (await inDrawio("window.lastLoad")).xml;
    assert.match(exported, /label="Product Search"/);
    assert.doesNotMatch(exported, /imageBorder=#e11d48/, "the highlighted preview was not exported");
    assert.equal(instance.highlight, null);
  });

  await step("design.md links to the design's artifacts open their tabs", async () => {
    await writeFile(
      path.join(root, "docs/architecture", slug, "design.md"),
      "# Links\n\nSee the [assessment](assessment.md), the [diagram](./architecture.drawio) and [notes](notes/adr-1.md).\n",
    );
    await page.click('[data-tab="design"]');
    await page.waitForSelector("#design-doc a[title='Open the assessment tab']");
    assert.equal(await page.getAttribute("#design-doc a:text('notes')", "href"), null, "other relative files are plain text");
    await page.click("#design-doc a:text('assessment')");
    assert.equal(await page.getAttribute('[data-tab="assessment"]', "aria-selected"), "true");
    assert.equal(await page.isVisible("#tab-assessment"), true);
  });

  await step("tabs are an accessible tab widget with arrow-key navigation", async () => {
    assert.equal(await page.getAttribute('[data-tab="design"]', "aria-controls"), "tab-design");
    assert.equal(await page.getAttribute("#tab-design", "aria-labelledby"), "tabbtn-design");
    assert.equal(await page.getAttribute('[data-tab="assessment"]', "tabindex"), "0");
    assert.equal(await page.getAttribute('[data-tab="design"]', "tabindex"), "-1");
    await page.focus('[data-tab="assessment"]');
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.getAttribute('[data-tab="design"]', "aria-selected"), "true");
    assert.equal(await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement).dataset.tab), "design");
    await page.keyboard.press("End");
    assert.equal(await page.getAttribute('[data-tab="policies"]', "aria-selected"), "true");
    await page.keyboard.press("Home");
    assert.equal(await page.getAttribute('[data-tab="diagram"]', "aria-selected"), "true");
    assert.equal(await page.getAttribute("#prompt-text", "aria-labelledby"), "prompt-title");
  });

  await step("toolbar buttons post attributed messages to the agent", async () => {
    await page.click('[data-tab="diagram"]');
    if (!useRealDrawio) {
      await page.click("#btn-explain");
      await until(() => sent.some((m) => m.includes("explain these components")), "explain message");
    }
    await page.click("#btn-changes");
    await page.fill("#prompt-text", "Use Azure SQL instead of Cosmos DB");
    await page.click("#prompt-dialog button[value=ok]");
    await until(() => sent.some((m) => m.includes("> Use Azure SQL instead of Cosmos DB")), "change request");
    await page.click("#btn-approve");
    await until(async () => (await service.getState(slug)).status === "approved", "approval");
    assert.ok(sent.some((m) => m.startsWith("[Canvas] The user approved the design")));
  });

  await step("the latest echo reconciles the tab when an agent view arrives in between", async () => {
    await page.click('[data-tab="diagram"]');
    await page.waitForTimeout(500);
    /** @type {() => void} */
    let release = () => undefined;
    const gate = new Promise((resolve) => (release = () => resolve(undefined)));
    /** @param {import("playwright-core").Route} route */
    const hold = async (route) => {
      await gate;
      await route.continue();
    };
    await page.route("**/api/view", hold);
    try {
      await page.click('[data-tab="design"]');
      await instance.invokeAction("show", { tab: "assessment" });
      await until(async () => (await page.getAttribute('[data-tab="assessment"]', "aria-selected")) === "true", "agent view shown");
      release();
      await until(() => instance.tab === "design", "server applied the click");
      await until(async () => (await page.getAttribute('[data-tab="design"]', "aria-selected")) === "true", "page reconciled to the server");
    } finally {
      release();
      await page.unroute("**/api/view", hold);
    }
  });

  await step("echoes of the page's own tab changes are not re-applied", async () => {
    await page.waitForTimeout(1000);
    let stateFetches = 0;
    /** @param {import("playwright-core").Request} request */
    const count = (request) => {
      if (request.url().endsWith("/api/state")) stateFetches++;
    };
    page.on("request", count);
    for (const tab of ["assessment", "design", "sequence", "policies", "questions", "assessment", "design"]) await page.click(`[data-tab="${tab}"]`);
    await page.waitForTimeout(1000);
    page.off("request", count);
    assert.equal(await page.getAttribute('[data-tab="design"]', "aria-selected"), "true");
    assert.equal(instance.tab, "design", "the server follows the page");
    assert.equal(stateFetches, 0, "own echoes trigger no refresh");
  });

  await step("dark mode follows the host attribute and reloads the editor in dark mode", async () => {
    await page.evaluate(() => document.documentElement.setAttribute("data-color-mode", "dark"));
    await until(async () => /[?&]dark=1/.test(String(await page.getAttribute("#drawio", "src"))), "dark editor");
    const bg = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--status-bar-color").trim());
    assert.equal(bg, "#0d1117");
    await page.screenshot({ path: path.join(SCREENSHOTS, "6-dark.png") });
  });

  await step("no failed requests, console errors or CSP violations", async () => {
    // The only expected failure is the <img src=x> injected into design.md above (sanitized, not executed).
    // The real editor's own requests (e.g. its /notifications endpoint) are out of scope.
    const unexpected = notFound.filter(
      (r) => !/\/favicon\.ico$/.test(r) && !/\/x$/.test(r) && !(useRealDrawio && / https:\/\/embed\.diagrams\.net\//.test(r)),
    );
    assert.deepEqual(unexpected, []);
    const relevant = consoleErrors.filter((e) => !/status of 404/.test(e));
    assert.deepEqual(relevant, []);
  });

  process.stdout.write(`\n${passed} steps passed. Screenshots: ${SCREENSHOTS}\n`);
} catch (error) {
  process.stdout.write(`not ok - ${error instanceof Error ? error.stack : String(error)}\n`);
  if (consoleErrors.length) process.stdout.write(`console errors:\n${consoleErrors.join("\n")}\n`);
  process.exitCode = 1;
} finally {
  await browser.close();
  host.closeAll();
  await rm(root, { recursive: true, force: true });
}
