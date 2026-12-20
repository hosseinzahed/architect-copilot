// @ts-check
import { test } from "node:test";
import assert from "node:assert/strict";
import { importExt } from "./helpers.mjs";

const { createRegistry, getDefaultRegistry, genericPack, azurePack } = await importExt("lib/providers/index.mjs");
const { isAllowedLibraryUrl } = await importExt("lib/providers/registry.mjs");
const { normalizeDiagram, checkIntegrity, TIERS } = await importExt("lib/core/model.mjs");
const { CAPABILITY_IDS } = await importExt("lib/core/capabilities.mjs");

const registry = getDefaultRegistry();

test("azure pack resolves curated icons and aliases", () => {
  const found = registry.findIcon("azure", "app-service");
  assert.ok(found);
  assert.equal(found.pack.id, "azure");
  assert.ok(registry.findIcon("azure", "cognitive-services"), "alias resolves");
  assert.equal(registry.findIcon("azure", "not-an-icon"), undefined);
});

test("every Azure service iconId and capability is valid", () => {
  for (const service of azurePack.services) {
    if (service.iconId) assert.ok(registry.findIcon("azure", service.iconId), `${service.name} -> ${service.iconId}`);
    assert.ok(TIERS.includes(service.tier), `${service.name} tier ${service.tier}`);
    for (const cap of service.capabilities ?? []) assert.ok(CAPABILITY_IDS.has(cap), `${service.name} capability ${cap}`);
  }
  for (const [cap] of genericPack.capabilityKeywords ?? []) assert.ok(CAPABILITY_IDS.has(cap), cap);
});

test("icons are URL-encoded data URIs without base64 or semicolons", () => {
  const shape = registry.resolveShape({ id: "kv", label: "Vault", provider: "azure", iconId: "key-vault" });
  assert.ok(shape);
  assert.match(shape.uri, /^data:image\/svg\+xml,%3Csvg/);
  assert.ok(!shape.uri.includes(";"), "draw.io splits styles on ';'");
  assert.ok(!shape.uri.includes("base64"));
  assert.deepEqual(registry.reverseIcon(shape.uri), { provider: "azure", iconId: "key-vault" });
});

test("service names resolve icons, providers, tiers and capabilities", () => {
  const node = { id: "db", label: "Orders DB", service: "Azure Cosmos DB" };
  assert.equal(registry.inferProvider(node), "azure");
  assert.equal(registry.inferTier(node), "data");
  assert.ok(registry.resolveShape(node));
  assert.ok(registry.capabilitiesOf(node).has("data-store"));
  assert.ok(registry.capabilitiesOf({ id: "gh", label: "GitHub", service: "GitHub" }).has("ci-cd"));
  assert.equal(registry.inferProvider({ id: "x", label: "X", service: "Azure Something New" }), "azure");
});

test("generic keyword icons cover non-platform components", () => {
  const shape = registry.resolveShape({ id: "u", label: "Customers" });
  assert.ok(shape);
  assert.equal(registry.reverseIcon(shape.uri)?.provider, "generic");
});

test("draw.io library URLs are allow-listed and reverse-mapped", () => {
  assert.ok(isAllowedLibraryUrl("img/lib/azure2/compute/Function_Apps.svg"));
  assert.ok(isAllowedLibraryUrl("https://app.diagrams.net/img/lib/azure2/databases/Azure_Cosmos_DB.svg"));
  assert.ok(!isAllowedLibraryUrl("https://evil.example.com/img/lib/x.svg"));
  assert.ok(!isAllowedLibraryUrl("img/lib/../../secret.svg"));
  assert.ok(!isAllowedLibraryUrl("javascript:alert(1)"));
  assert.equal(registry.reverseIcon("img/lib/azure2/databases/Azure_Cosmos_DB.svg")?.provider, "azure");
});

test("group types are inferred from names, platform packs first", () => {
  assert.equal(registry.inferGroupType({ id: "prod-vnet", label: "Production VNet" }), "vnet");
  assert.equal(registry.inferGroupType({ id: "rg-app", label: "rg-app" }), "resource-group");
  assert.equal(registry.inferGroupType({ id: "vpc", label: "Main VPC" }), "network");
  assert.ok(registry.isNetworkGroup({ id: "a", label: "Spoke", type: "subnet" }));
  assert.ok(!registry.isNetworkGroup({ id: "a", label: "Backend", type: "zone" }));
});

test("searchIcons ranks curated exact matches first", () => {
  const results = registry.searchIcons("key vault", { limit: 5 });
  assert.equal(results[0].iconId, "key-vault");
  assert.ok(registry.searchIcons("", { provider: "generic" }).every((r) => r.provider === "generic"));
});

test("describe lists packs with frameworks and research hints", () => {
  const packs = registry.describe();
  assert.deepEqual(
    packs.map((p) => p.id),
    ["azure", "generic"],
  );
  assert.deepEqual(
    packs[0].frameworks.map((f) => f.id),
    ["waf", "caf"],
  );
  assert.ok(packs[0].research?.tools?.includes("microsoft-learn-microsoft_docs_search"));
  assert.ok(packs[0].iconCount > 600);
});

test("activePacks follows node providers and target platforms", () => {
  const diagram = { title: "t", nodes: [{ id: "a", label: "A", service: "Azure Functions" }], connections: [] };
  assert.deepEqual(
    registry.activePacks(diagram).map((p) => p.id),
    ["azure"],
  );
  assert.deepEqual(registry.activePacks({ title: "t", nodes: [{ id: "u", label: "User" }], connections: [] }), []);
  assert.deepEqual(
    registry.activePacks({ title: "t", nodes: [], connections: [] }, ["azure"]).map((p) => p.id),
    ["azure"],
  );
});

test("capabilities: services and explicit icons win over label keywords", () => {
  const caps = (/** @type {any} */ node) => registry.capabilitiesOf({ id: "n", ...node });
  // A recognized service keeps its curated capabilities even when its label contains keywords.
  assert.ok(!caps({ label: "VPN Gateway", service: "Azure VPN Gateway" }).has("entry-point"));
  // Unrecognized components need specific ingress or CI/CD phrases, not bare words.
  assert.ok(!caps({ label: "Payment Gateway" }).has("entry-point"));
  assert.ok(!caps({ label: "Outbound proxy" }).has("entry-point"));
  assert.ok(caps({ label: "API gateway" }).has("entry-point"));
  assert.ok(!caps({ label: "Data Pipeline" }).has("ci-cd"));
  assert.ok(caps({ label: "Deployment pipeline" }).has("ci-cd"));
  // Workload identities are not user identity providers.
  assert.ok(!caps({ label: "Managed Identity", service: "Azure Managed Identity" }).has("identity"));
  assert.ok(!caps({ label: "Workload identity" }).has("identity"));
  assert.ok(caps({ label: "Identity provider" }).has("identity"));
  // Explicit generic icons contribute capabilities.
  assert.ok(caps({ label: "Sign-in", provider: "generic", iconId: "identity" }).has("identity"));
  assert.ok(caps({ label: "Jobs", provider: "generic", iconId: "queue" }).has("messaging"));
});

test("capabilities: Front Door and Application Gateway protect ingress only with a WAF", () => {
  const caps = (/** @type {any} */ node) => registry.capabilitiesOf({ id: "n", ...node });
  const fd = { label: "Front Door", service: "Azure Front Door" };
  assert.ok(!caps(fd).has("ingress-protection"));
  assert.ok(!caps(fd).has("web-application-firewall"));
  assert.ok(caps({ ...fd, properties: { waf: "Prevention" } }).has("web-application-firewall"));
  assert.ok(!caps({ ...fd, properties: { waf: "disabled" } }).has("web-application-firewall"));
  assert.ok(
    !caps({ label: "AppGW", service: "Azure Application Gateway", properties: { sku: "WAF_v2", waf: "disabled" } }).has("web-application-firewall"),
    "an explicitly disabled WAF wins over the SKU",
  );
  assert.ok(!caps({ label: "AppGW", service: "Azure Application Gateway", properties: { sku: "WAF_v2", waf: "none" } }).has("web-application-firewall"), "any negative value counts");
  assert.ok(caps({ label: "AppGW", service: "Azure Application Gateway", properties: { sku: "Standard_v2", waf: "none", wafPolicy: "waf-prod" } }).has("web-application-firewall"));
  assert.ok(caps({ label: "AppGW", service: "Azure Application Gateway", properties: { sku: "WAF_v2" } }).has("ingress-protection"));
  assert.ok(!caps({ label: "Firewall", service: "Azure Firewall" }).has("web-application-firewall"));
  assert.ok(caps({ label: "WAF", service: "Azure Web Application Firewall" }).has("web-application-firewall"));
});

test("platforms: a recognized service activates its pack whatever the icon provider", () => {
  const node = { id: "a", label: "Orders", provider: "generic", iconId: "api", service: "Azure App Service", tier: "compute" };
  assert.ok(registry.platformsOf(node).has("azure"));
  assert.deepEqual(
    registry.activePacks({ title: "t", nodes: [node], connections: [] }).map((p) => p.id),
    ["azure"],
  );
});

test("platforms: icon ids shared by several packs do not activate a platform", () => {
  const aws = {
    title: "AWS",
    nodes: [
      { id: "u", label: "Users", iconId: "users", tier: "client" },
      { id: "b", label: "Browser", provider: "aws", iconId: "browser", tier: "client" },
      { id: "fn", label: "Orders", service: "AWS Lambda", tier: "compute" },
    ],
    connections: [],
  };
  assert.deepEqual(registry.activePacks(aws, ["aws"]), []);
  assert.ok(!registry.platformsOf(aws.nodes[0]).has("azure"));
  assert.ok(registry.platformsOf({ id: "a", label: "A", provider: "generic", iconId: "app-service" }).has("azure"), "an Azure-only icon still counts");
});

test("group keywords: logical hubs are not virtual networks", () => {
  assert.notEqual(registry.inferGroupType({ id: "event-hub", label: "Event Hub" }), "vnet");
  assert.ok(!registry.isNetworkGroup({ id: "iot-hub", label: "IoT Hub" }));
  assert.equal(registry.inferGroupType({ id: "hub", label: "Hub network" }), "vnet");
});

test("normalizeDiagram drops invalid entries, keeps properties and infers providers", () => {
  const diagram = normalizeDiagram(
    {
      title: "Web",
      nodes: [
        { id: "api", label: "API", service: "Azure App Service", tier: "Compute", properties: { sku: "P1v3", nested: { x: 1 } }, junk: true },
        { id: "", label: "bad" },
      ],
      connections: [{ from: "api", to: "api" }, { source: "api" }],
      groups: [{ id: "g", label: "G", children: ["api"], type: "VNet" }],
    },
    registry,
  );
  assert.equal(diagram.nodes.length, 1);
  assert.deepEqual(diagram.nodes[0], { id: "api", label: "API", provider: "azure", service: "Azure App Service", tier: "compute", properties: { sku: "P1v3" } });
  assert.equal(diagram.connections.length, 1);
  assert.equal(diagram.groups?.[0].type, "vnet");
});

test("checkIntegrity reports broken references", () => {
  assert.equal(checkIntegrity({ title: "x", nodes: [{ id: "a", label: "A" }], connections: [] }), null);
  assert.match(String(checkIntegrity({ title: "x", nodes: [{ id: "a", label: "A" }], connections: [{ from: "a", to: "b" }] })), /missing node/);
  assert.match(
    String(
      checkIntegrity({
        title: "x",
        nodes: [{ id: "a", label: "A" }],
        connections: [],
        groups: [
          { id: "g1", label: "1", children: ["a"] },
          { id: "g2", label: "2", children: ["a"] },
        ],
      }),
    ),
    /more than one group/,
  );
});

test("a registry with only the generic pack works", () => {
  const generic = createRegistry([genericPack]);
  const node = { id: "q", label: "Orders queue", service: "Amazon SQS" };
  assert.equal(generic.inferProvider(node), undefined);
  assert.ok(generic.resolveShape(node));
  assert.ok(generic.capabilitiesOf(node).has("messaging"));
  assert.equal(generic.findIcon("azure", "app-service"), undefined);
  assert.equal(generic.describe().length, 1);
});
