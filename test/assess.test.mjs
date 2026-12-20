// @ts-check
// Validation tests ported from archiverge (MIT) architectureValidation.test.ts and
// architectureAssessment.test.ts, plus Azure WAF/CAF pack and generic-only coverage.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importExt } from "./helpers.mjs";

const { validateArchitecture, assessArchitecture, stars } = await importExt("lib/core/assess.mjs");
const { getDefaultRegistry, createRegistry, genericPack } = await importExt("lib/providers/index.mjs");
const { cafNameProblem } = await importExt("lib/providers/azure/rules.mjs");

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
      ...webApp.nodes.map((n) =>
        n.id === "db"
          ? { ...n, properties: { zones: "1,2,3", sku: "GP_Gen5_4", publicNetworkAccess: "disabled" } }
          : n.id === "api"
            ? { ...n, properties: { sku: "P1v3", zones: "3" } }
            : n.id === "fd"
              ? { ...n, properties: { sku: "Premium_AzureFrontDoor", waf: "Prevention" } }
              : n,
      ),
      { id: "entra", label: "Entra ID", service: "Microsoft Entra ID", iconId: "entra-id", tier: "security" },
      { id: "mi", label: "Managed Identity", service: "Azure Managed Identity", iconId: "managed-identity", tier: "security" },
      { id: "pe", label: "Private Endpoint", service: "Azure Private Endpoint", iconId: "private-endpoint", tier: "edge" },
      { id: "def", label: "Defender", service: "Microsoft Defender for Cloud", iconId: "defender-for-cloud", tier: "security" },
      { id: "gh", label: "GitHub", service: "GitHub", tier: "devops" },
    ],
    connections: [...webApp.connections, { from: "api", to: "mi" }, { from: "pe", to: "db" }],
  };
  const after = assessArchitecture(improved, { registry });
  const score = (/** @type {any} */ r, /** @type {string} */ id) => r.pillars[0].pillars.find((/** @type {any} */ p) => p.id === id).score;
  assert.ok(score(after, "security") > score(before, "security"));
  assert.ok(score(after, "operations") > score(before, "operations"));
  assert.equal(score(after, "security"), 5);
  assert.equal(byId(after.findings, "caf-automation").status, "pass");
});

test("assess: Azure controls are evaluated per node with explicit values", () => {
  /** @param {any} diagram */
  const check = (diagram, /** @type {string} */ id) => byId(assessArchitecture(diagram, { registry }).findings, id);
  const vm = { id: "vm", label: "Worker", service: "Azure Virtual Machines", tier: "compute" };
  const sql = { id: "db", label: "DB", service: "Azure SQL Database", tier: "data" };
  const base = { title: "t", nodes: [vm, sql], connections: [{ from: "vm", to: "db" }] };
  // Negative values don't count as declared controls.
  assert.equal(check({ ...base, nodes: [vm, { ...sql, properties: { backup: "disabled", zoneRedundant: "false" } }] }, "waf-rel-backup").status, "warn");
  assert.equal(check({ ...base, nodes: [vm, { ...sql, properties: { zoneRedundant: "false" } }] }, "waf-rel-redundancy").status, "warn");
  assert.equal(check({ ...base, nodes: [{ ...vm, properties: { identity: "none" } }, sql] }, "waf-sec-workload-identity").status, "warn");
  assert.equal(check({ ...base, nodes: [{ ...vm, properties: { identity: "SystemAssigned" } }, sql] }, "waf-sec-workload-identity").status, "pass");
  assert.equal(check({ ...base, nodes: [{ ...vm, properties: { identity: "user-assigned" } }, sql] }, "waf-sec-workload-identity").status, "pass");
  assert.equal(
    check({ ...base, nodes: [{ ...vm, properties: { identity: "service principal using client secret" } }, sql] }, "waf-sec-workload-identity").status,
    "warn",
    "a stored credential is not a managed identity",
  );
  // A disconnected managed identity doesn't cover the workload; a connected one does.
  const mi = { id: "mi", label: "MI", service: "Azure Managed Identity", tier: "security" };
  assert.equal(check({ ...base, nodes: [vm, sql, mi] }, "waf-sec-workload-identity").status, "warn");
  assert.equal(check({ ...base, nodes: [vm, sql, mi], connections: [...base.connections, { from: "vm", to: "mi" }] }, "waf-sec-workload-identity").status, "pass");
  // PaaS stores need public access disabled: a private endpoint alone leaves the public endpoint on.
  const pe = { id: "pe", label: "PE", service: "Azure Private Endpoint", tier: "edge" };
  const other = { id: "db2", label: "Public DB", service: "Azure Cosmos DB", tier: "data", properties: { publicNetworkAccess: "Enabled" } };
  const net = check({ ...base, nodes: [vm, sql, other, pe], connections: [...base.connections, { from: "pe", to: "db" }] }, "waf-sec-network");
  assert.equal(net.status, "warn");
  assert.deepEqual(net.nodes, ["db", "db2"]);
  assert.match(net.recommendation, /private endpoint alone/);
  assert.equal(check({ ...base, nodes: [vm, { ...sql, properties: { publicNetworkAccess: "Disabled" } }] }, "waf-sec-network").status, "pass");
  assert.equal(check({ ...base, nodes: [vm, { ...sql, properties: { publicNetworkAccess: "not configured" } }] }, "waf-sec-network").status, "warn", "unspecified is not disabled");
  // VNet-injected services are private when placed in the VNet.
  const sqlMi = { id: "sqlmi", label: "SQL MI", service: "Azure SQL Managed Instance", tier: "data" };
  const vnet = { id: "vnet", label: "app-vnet", type: "vnet", children: ["sqlmi"] };
  assert.equal(check({ title: "t", nodes: [vm, sqlMi], connections: [{ from: "vm", to: "sqlmi" }], groups: [vnet] }, "waf-sec-network").status, "pass");
  // Declared autoscale satisfies the performance check as well as the cost check.
  assert.equal(check({ ...base, nodes: [{ ...vm, properties: { autoscale: "enabled" } }, sql] }, "waf-perf-scale").status, "pass");
  assert.equal(check({ ...base, nodes: [{ ...vm, properties: { autoscale: "off" } }, sql] }, "waf-perf-scale").status, "warn");
  // Only a WAF protects public ingress; a network firewall does not.
  const client = { id: "c", label: "Browser", tier: "client" };
  const fd = { id: "fd", label: "Front Door", service: "Azure Front Door", tier: "edge" };
  const fw = { id: "fw", label: "Firewall", service: "Azure Firewall", tier: "security" };
  const edge = { title: "t", nodes: [client, fd, fw, vm], connections: [{ from: "c", to: "fd" }, { from: "fd", to: "vm" }] };
  assert.equal(check(edge, "waf-sec-edge").status, "warn");
  assert.equal(check({ ...edge, nodes: [client, { ...fd, properties: { waf: "Prevention" } }, fw, vm] }, "waf-sec-edge").status, "pass");
  // Managed identity alone is not a user identity provider.
  assert.equal(check({ ...base, nodes: [vm, sql, mi] }, "caf-identity").status, "warn");
});

test("assess: malformed entries are reported, not thrown, with a registry", () => {
  const result = assessArchitecture(
    /** @type {any} */ ({ title: "t", nodes: [null, { id: "a", label: "A", service: "Azure App Service", tier: "compute" }], connections: [null, { from: "a" }], groups: [null, { id: "g", label: "G", children: "a" }] }),
    { registry },
  );
  assert.equal(result.status, "fail");
  assert.ok(result.findings.some((/** @type {any} */ f) => f.id === "schema-node-0"));
  assert.ok(validateArchitecture({ title: "t", nodes: [null] }, { registry }).findings.some((/** @type {any} */ f) => f.id === "schema-node-0"));
});

test("assess: CAF naming checks use resource abbreviations", () => {
  assert.equal(cafNameProblem("app-service", "app-orders-prod-001"), null);
  assert.match(String(cafNameProblem("app-service", "orders-web")), /'app-' prefix/);
  assert.equal(cafNameProblem("storage-account", "stordersprod001"), null);
  assert.match(String(cafNameProblem("storage-account", "st-orders")), /no hyphens/);
  assert.equal(cafNameProblem("key-vault", "kv-orders-prod"), null);
  assert.equal(cafNameProblem("data-lake", "stlakeprod001"), null, "ADLS Gen2 is a storage account");
  assert.match(String(cafNameProblem("data-lake", "dls-lake")), /no hyphens/);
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
  const network = (/** @type {any} */ d) =>
    assessArchitecture(d, { registry, platforms: ["aws"] }).pillars[0].pillars.find((/** @type {any} */ p) => p.id === "security").checks.find((/** @type {any} */ c) => c.id === "gen-sec-network");
  const vpn = { id: "vpn", label: "Site-to-site VPN", tier: "edge" };
  assert.ok(!network({ ...aws, nodes: [...aws.nodes, vpn] }).satisfied, "an unrelated VPN does not protect the table");
  assert.ok(network({ ...aws, nodes: [...aws.nodes, vpn], connections: [...aws.connections, { from: "vpn", to: "db" }] }).satisfied);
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
