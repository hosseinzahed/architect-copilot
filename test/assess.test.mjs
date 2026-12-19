// @ts-check
// Validation tests ported from archiverge (MIT) architectureValidation.test.ts and
// architectureAssessment.test.ts, plus Azure WAF/CAF pack and generic-only coverage.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { EXT_DIR } from "./helpers.mjs";

const { validateArchitecture, assessArchitecture, stars } = await import(path.join(EXT_DIR, "lib/core/assess.mjs"));
const { getDefaultRegistry, createRegistry, genericPack } = await import(path.join(EXT_DIR, "lib/providers/index.mjs"));
const { cafNameProblem } = await import(path.join(EXT_DIR, "lib/providers/azure/rules.mjs"));

const registry = getDefaultRegistry();
const webApp = {
  title: "Web App",
  nodes: [
    { id: "client", label: "Browser", tier: "client" },
    { id: "fd", label: "Front Door", service: "Azure Front Door", iconId: "front-door", tier: "edge" },
    { id: "api", label: "API", service: "Azure App Service", iconId: "app-service", tier: "compute" },
    { id: "db", label: "Orders DB", service: "Azure SQL Database", iconId: "sql-database", tier: "data" },
    { id: "kv", label: "Vault", service: "Azure Key Vault", iconId: "key-vault", tier: "security" },
    { id: "mon", label: "Monitor", service: "Azure Monitor", iconId: "monitor", tier: "monitoring" },
  ],
  connections: [
    { from: "client", to: "fd" },
    { from: "fd", to: "api" },
    { from: "api", to: "db" },
    { from: "api", to: "kv" },
  ],
};

/** @param {any[]} findings @param {string} id */
const byId = (findings, id) => findings.find((f) => f.id === id);

test("validate: fails without a diagram or nodes", () => {
  assert.equal(validateArchitecture(null).status, "fail");
  const empty = validateArchitecture({ title: "x", nodes: [] });
  assert.equal(empty.status, "fail");
  assert.ok(empty.findings.some((f) => f.message === "Diagram has no nodes."));
});

test("validate: well-formed diagram has no failures", () => {
  const result = validateArchitecture(webApp, { registry });
  assert.equal(result.counts.fail, 0);
});

test("validate: flags invalid tiers, duplicate ids and dangling connections", () => {
  const result = validateArchitecture(
    {
      title: "x",
      nodes: [
        { id: "dup", label: "A", tier: "bogus" },
        { id: "dup", label: "B", tier: "compute" },
      ],
      connections: [{ from: "dup", to: "ghost" }],
    },
    { registry },
  );
  assert.equal(result.status, "fail");
  assert.ok(byId(result.findings, "schema-tiers"));
  assert.equal(byId(result.findings, "schema-ids").status, "fail");
  assert.equal(byId(result.findings, "schema-connections").status, "fail");
});

test("validate: icon mapping problems", () => {
  const result = validateArchitecture(
    {
      title: "x",
      nodes: [
        { id: "a", label: "App", service: "Azure App Service", tier: "compute", iconId: "nope" },
        { id: "b", label: "New thing", service: "Azure Brand New Service", tier: "compute" },
        { id: "c", label: "C", iconUrl: "https://evil.example.com/a.svg", tier: "compute" },
      ],
      connections: [],
    },
    { registry },
  );
  assert.equal(byId(result.findings, "icons-unknown").status, "fail");
  assert.equal(byId(result.findings, "icons-url").status, "fail");
  assert.equal(byId(result.findings, "icons-missing").status, "warn");
});

test("validate: policies are listed for review or checked when they declare terms", () => {
  const result = validateArchitecture(webApp, {
    registry,
    policies: [
      { id: "p1", category: "security", rule: "Data stays in the EU" },
      { id: "p2", category: "network", rule: "No public IP addresses", check: { forbid: ["public-ip"] } },
      { id: "p3", category: "security", rule: "Use a WAF", check: { require: ["waf"] } },
      { id: "p4", category: "x", rule: "Disabled", enabled: false },
    ],
  });
  assert.equal(byId(result.findings, "policy-p1").status, "info");
  assert.equal(byId(result.findings, "policy-p2").status, "pass");
  assert.equal(byId(result.findings, "policy-p3").status, "fail");
  assert.equal(byId(result.findings, "policy-p4"), undefined);
});

test("assess: Azure designs are scored with Azure WAF and checked against CAF", () => {
  const result = assessArchitecture(webApp, { registry, version: 2 });
  assert.deepEqual(result.packs, ["azure"]);
  assert.equal(result.pillars.length, 1);
  assert.equal(result.pillars[0].name, "Azure Well-Architected Framework");
  const security = result.pillars[0].pillars.find((/** @type {any} */ p) => p.id === "security");
  assert.ok(security.total >= 4);
  assert.ok(security.checks.find((/** @type {any} */ c) => c.id === "waf-sec-secrets").satisfied);
  assert.ok(!security.checks.find((/** @type {any} */ c) => c.id === "waf-sec-identity").satisfied);
  const network = byId(result.findings, "waf-sec-network");
  assert.equal(network.status, "warn");
  assert.deepEqual(network.nodes, ["db"]);
  assert.match(network.reference, /^https:\/\/learn\.microsoft\.com\//);
  assert.equal(byId(result.findings, "caf-identity").status, "warn");
  assert.equal(byId(result.findings, "caf-management").status, "pass");
  assert.equal(byId(result.findings, "caf-automation").status, "warn");
  assert.match(result.markdown, /## Azure Well-Architected Framework/);
  assert.match(result.markdown, /\| Security \| [★☆]+ \(\d\/5\)/);
  assert.match(result.markdown, /### CAF: Identity and access management/);
  assert.match(result.markdown, /from diagram version 2/);
});

test("assess: improving the design raises pillar scores", () => {
  const before = assessArchitecture(webApp, { registry });
  const improved = {
    ...webApp,
    nodes: [
      ...webApp.nodes.map((n) => (n.id === "db" ? { ...n, properties: { zones: "1,2,3", sku: "GP_Gen5_4" } } : n.id === "api" ? { ...n, properties: { sku: "P1v3", zones: "3" } } : n)),
      { id: "entra", label: "Entra ID", service: "Microsoft Entra ID", iconId: "entra-id", tier: "security" },
      { id: "mi", label: "Managed Identity", service: "Azure Managed Identity", iconId: "managed-identity", tier: "security" },
      { id: "pe", label: "Private Endpoint", service: "Azure Private Endpoint", iconId: "private-endpoint", tier: "edge" },
      { id: "def", label: "Defender", service: "Microsoft Defender for Cloud", iconId: "defender-for-cloud", tier: "security" },
      { id: "gh", label: "GitHub", service: "GitHub", tier: "devops" },
    ],
  };
  const after = assessArchitecture(improved, { registry });
  const score = (/** @type {any} */ r, /** @type {string} */ id) => r.pillars[0].pillars.find((/** @type {any} */ p) => p.id === id).score;
  assert.ok(score(after, "security") > score(before, "security"));
  assert.ok(score(after, "operations") > score(before, "operations"));
  assert.equal(score(after, "security"), 5);
  assert.equal(byId(after.findings, "caf-automation").status, "pass");
});

test("assess: CAF naming checks use resource abbreviations", () => {
  assert.equal(cafNameProblem("app-service", "app-orders-prod-001"), null);
  assert.match(String(cafNameProblem("app-service", "orders-web")), /'app-' prefix/);
  assert.equal(cafNameProblem("storage-account", "stordersprod001"), null);
  assert.match(String(cafNameProblem("storage-account", "st-orders")), /no hyphens/);
  assert.equal(cafNameProblem("key-vault", "kv-orders-prod"), null);
  const result = assessArchitecture(
    { title: "n", nodes: [{ id: "a", label: "A", service: "Azure App Service", iconId: "app-service", tier: "compute", properties: { name: "orders" } }], connections: [] },
    { registry },
  );
  assert.equal(byId(result.findings, "caf-naming").status, "warn");
  assert.deepEqual(byId(result.findings, "caf-naming").nodes, ["a"]);
});

test("assess: platforms without a pack use the generic pillar model", () => {
  const aws = {
    title: "AWS app",
    nodes: [
      { id: "u", label: "Users", tier: "client" },
      { id: "alb", label: "Load balancer", service: "Elastic Load Balancing", tier: "edge" },
      { id: "fn", label: "Orders", service: "AWS Lambda", tier: "compute" },
      { id: "db", label: "Orders table", service: "Amazon DynamoDB", tier: "data" },
    ],
    connections: [
      { from: "u", to: "alb" },
      { from: "alb", to: "fn" },
      { from: "fn", to: "db" },
    ],
  };
  const result = assessArchitecture(aws, { registry, platforms: ["aws"] });
  assert.deepEqual(result.packs, []);
  assert.equal(result.pillars[0].framework, "generic");
  assert.ok(!result.findings.some((/** @type {any} */ f) => f.framework === "caf"));
  const cost = result.pillars[0].pillars.find((/** @type {any} */ p) => p.id === "cost");
  assert.ok(cost.checks.find((/** @type {any} */ c) => c.id === "gen-cost-elastic").satisfied, "Lambda counts as serverless");
});

test("assess: the core runs with only the generic pack loaded", () => {
  const generic = createRegistry([genericPack]);
  const result = assessArchitecture(webApp, { registry: generic });
  assert.deepEqual(result.packs, []);
  assert.equal(result.pillars[0].framework, "generic");
  assert.equal(result.counts.fail, 1, "Azure icon ids are unknown without the Azure pack");
  assert.equal(byId(result.findings, "icons-unknown").status, "fail");
});

test("stars renders 0-5 scores", () => {
  assert.equal(stars(3), "★★★☆☆ (3/5)");
  assert.equal(stars(null), "n/a");
});
