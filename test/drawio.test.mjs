// @ts-check
// Ported from archiverge (MIT) src/renderer/src/utils/drawioGenerator.test.ts, adapted to the
// provider registry and <object>-wrapped cells.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { absoluteNode, groupCells, nodeCell, importExt } from "./helpers.mjs";

const { getDefaultRegistry } = await importExt("lib/providers/index.mjs");
const { generateDrawioXml, toMxFile, drawioShareUrl, layoutPositionFromCell } = await importExt("lib/core/drawio.mjs");
const { withLayoutMetadata, computeLayout } = await importExt("lib/core/layout.mjs");

const registry = getDefaultRegistry();
/** @param {any} data */
const render = (data, highlight = []) => generateDrawioXml(data, { registry, highlight });

test("splits sparse zones into compact visual segments", () => {
  const data = {
    title: "Sparse Zone",
    nodes: [
      { id: "entry", label: "Entry", service: "Azure Front Door", iconId: "front-door", tier: "edge" },
      { id: "step1", label: "Step 1", service: "Azure App Service", iconId: "app-service", tier: "compute" },
      { id: "step2", label: "Step 2", service: "Azure App Service", iconId: "app-service", tier: "compute" },
      { id: "step3", label: "Step 3", service: "Azure App Service", iconId: "app-service", tier: "compute" },
      { id: "step4", label: "Step 4", service: "Azure App Service", iconId: "app-service", tier: "compute" },
      { id: "exit", label: "Exit", service: "Azure Front Door", iconId: "front-door", tier: "edge" },
    ],
    connections: [
      { from: "entry", to: "step1" },
      { from: "step1", to: "step2" },
      { from: "step2", to: "step3" },
      { from: "step3", to: "step4" },
      { from: "step4", to: "exit" },
    ],
    groups: [{ id: "edge-zone", label: "Edge Zone", type: "zone", children: ["entry", "exit"] }],
  };
  const geometries = groupCells(render(data), "Edge Zone");
  assert.equal(geometries.length, 2);
  assert.ok(geometries.every((g) => g.width <= 220 && g.height <= 150));
});

test("keeps adjacent grouped nodes in one zone", () => {
  const data = {
    title: "Compact Zone",
    nodes: [
      { id: "api", label: "API", service: "Azure App Service", iconId: "app-service", tier: "compute" },
      { id: "worker", label: "Worker", service: "Azure Functions", iconId: "functions", tier: "compute" },
      { id: "queue", label: "Queue", service: "Azure Service Bus", iconId: "service-bus", tier: "integration" },
    ],
    connections: [
      { from: "api", to: "worker" },
      { from: "worker", to: "queue" },
    ],
    groups: [{ id: "backend", label: "Backend Zone", children: ["api", "worker"] }],
  };
  const geometries = groupCells(render(data), "Backend Zone");
  assert.equal(geometries.length, 1);
  assert.ok(geometries[0].width > 220);
});

test("keeps VNet groups as one container around protected services", () => {
  const data = {
    title: "VNet Group",
    nodes: [
      { id: "client", label: "Client", tier: "client" },
      { id: "edge", label: "Edge", service: "Azure Front Door", iconId: "front-door", tier: "edge" },
      { id: "api", label: "API", service: "Azure App Service", iconId: "app-service", tier: "compute" },
      { id: "db", label: "DB", service: "Azure SQL Database", iconId: "sql-database", tier: "data" },
      { id: "kv", label: "Key Vault", service: "Azure Key Vault", iconId: "key-vault", tier: "security" },
      { id: "mon", label: "Monitor", service: "Azure Monitor", iconId: "monitor", tier: "monitoring" },
    ],
    connections: [
      { from: "client", to: "edge" },
      { from: "edge", to: "api" },
      { from: "api", to: "db" },
      { from: "db", to: "kv" },
      { from: "kv", to: "mon" },
    ],
    groups: [{ id: "prod-vnet", label: "prod-vnet", type: "vnet", children: ["api", "mon"] }],
  };
  const geometries = groupCells(render(data), "prod-vnet");
  assert.equal(geometries.length, 1);
  assert.ok(geometries[0].width > 500);
});

test("expands zone bounds to include labels below icon nodes", () => {
  const data = {
    title: "Label Bounds",
    nodes: [
      { id: "api", label: "Python API", service: "Azure App Service", iconId: "app-service", tier: "compute" },
      { id: "db", label: "PostgreSQL DB", service: "Azure Database for PostgreSQL", iconId: "postgresql", tier: "data" },
      { id: "kv", label: "Key Vault", service: "Azure Key Vault", iconId: "key-vault", tier: "security" },
    ],
    connections: [
      { from: "api", to: "db" },
      { from: "db", to: "kv" },
    ],
    groups: [{ id: "app-boundary", label: "Application Boundary", children: ["api", "db", "kv"] }],
  };
  const xml = render(data);
  const [boundary] = groupCells(xml, "Application Boundary");
  const keyVault = nodeCell(xml, "Key Vault");
  assert.ok(boundary && keyVault);
  assert.equal(keyVault.parent, boundary.id);
  assert.ok(boundary.height - (keyVault.y + keyVault.height) >= 36);
});

test("keeps lower icons clear of labels from vertically stacked nodes", () => {
  const data = {
    title: "Label Collision",
    nodes: [
      { id: "kv", label: "Key Vault", service: "Azure Key Vault", iconId: "key-vault", tier: "security" },
      { id: "insights", label: "Application Insights", service: "Application Insights", iconId: "app-insights", tier: "monitoring" },
    ],
    connections: [],
  };
  const xml = render(data);
  const kv = nodeCell(xml, "Key Vault");
  const ai = nodeCell(xml, "Application Insights");
  assert.ok(kv && ai);
  assert.ok(ai.y - (kv.y + kv.height + 24) >= 36);
});

test("repairs stale coordinates that place a lower icon over the label above it", () => {
  const data = {
    title: "Stale Label Collision",
    nodes: [
      { id: "kv", label: "Key Vault", service: "Azure Key Vault", iconId: "key-vault", tier: "security" },
      { id: "insights", label: "Application Insights", service: "Application Insights", iconId: "app-insights", tier: "monitoring" },
    ],
    connections: [],
    layout: { nodes: { kv: { x: 40, y: 40 }, insights: { x: 40, y: 70 } } },
  };
  const xml = render(data);
  const kv = nodeCell(xml, "Key Vault");
  const ai = nodeCell(xml, "Application Insights");
  assert.ok(kv && ai);
  assert.ok(ai.y - (kv.y + kv.height + 24) >= 36);
});

test("places application, data, security, then operations from top to bottom", () => {
  const data = {
    title: "Layer Order",
    nodes: [
      { id: "monitor", label: "Observability", service: "Azure Monitor", iconId: "monitor", tier: "monitoring" },
      { id: "storage", label: "Storage", service: "Azure Blob Storage", iconId: "blob-storage", tier: "storage" },
      { id: "app", label: "App Service", service: "Azure App Service", iconId: "app-service", tier: "compute" },
      { id: "security", label: "Security", service: "Azure Key Vault", iconId: "key-vault", tier: "security" },
      { id: "data", label: "Database", service: "Azure SQL Database", iconId: "sql-database", tier: "data" },
      { id: "support", label: "Support", service: "Azure DevOps", iconId: "devops", tier: "support" },
    ],
    connections: [
      { from: "app", to: "storage" },
      { from: "app", to: "data" },
      { from: "storage", to: "security" },
      { from: "data", to: "security" },
      { from: "security", to: "monitor" },
      { from: "security", to: "support" },
    ],
  };
  const xml = render(data);
  const y = (/** @type {string} */ label) => /** @type {number} */ (nodeCell(xml, label)?.y);
  assert.ok(y("App Service") < y("Storage"));
  assert.ok(y("App Service") < y("Database"));
  assert.ok(y("Storage") < y("Security"));
  assert.ok(y("Database") < y("Security"));
  assert.ok(y("Security") < y("Observability"));
  assert.ok(y("Security") < y("Support"));
});

test("renders source-control nodes with icons in the operations band", () => {
  const data = {
    title: "Source Control",
    nodes: [
      { id: "app", label: "App", service: "Azure App Service" },
      { id: "security", label: "Security", service: "Azure Key Vault" },
      { id: "github", label: "GitHub Source", service: "GitHub", tier: "devops" },
      { id: "repos", label: "Azure Repos Source", service: "Azure DevOps", tier: "devops" },
    ],
    connections: [],
  };
  const xml = render(data);
  const github = nodeCell(xml, "GitHub Source");
  const repos = nodeCell(xml, "Azure Repos Source");
  const security = nodeCell(xml, "Security");
  assert.ok(github && repos && security);
  assert.match(github.style, /shape=image/);
  assert.match(repos.style, /shape=image/);
  assert.ok(!github.style.includes("rounded=1"));
  assert.ok(security.y < github.y && security.y < repos.y);
});

test("preserves unchanged node coordinates when adding a connected node", () => {
  const initial = withLayoutMetadata(
    {
      title: "Stable",
      nodes: [
        { id: "client", label: "Client", tier: "client" },
        { id: "api", label: "API", service: "Azure App Service", iconId: "app-service", tier: "compute" },
      ],
      connections: [{ from: "client", to: "api" }],
    },
    null,
    registry,
  );
  const before = render(initial);
  const refined = withLayoutMetadata(
    {
      title: "Stable",
      nodes: [
        { id: "client", label: "Client", tier: "client" },
        { id: "api", label: "API", service: "Azure App Service", iconId: "app-service", tier: "compute" },
        { id: "redis", label: "Redis", service: "Azure Cache for Redis", iconId: "redis", tier: "data" },
      ],
      connections: [
        { from: "client", to: "api" },
        { from: "api", to: "redis", label: "Cache" },
      ],
    },
    initial,
    registry,
  );
  const after = render(refined);
  assert.deepEqual(nodeCell(after, "Client"), nodeCell(before, "Client"));
  assert.deepEqual(nodeCell(after, "API"), nodeCell(before, "API"));
  assert.ok(nodeCell(after, "Redis"));
});

test("cells carry round-trip metadata, stable ids and escaped labels", () => {
  const data = {
    title: 'A & B "quoted" <title>',
    nodes: [
      { id: "api", label: "Orders <API>", provider: "azure", service: "Azure App Service", iconId: "app-service", tier: "compute", properties: { sku: "P1v3" } },
      { id: "x", label: "Mystery box", tier: "compute" },
    ],
    connections: [
      { from: "api", to: "x", label: "R&W" },
      { from: "api", to: "x", label: "second" },
    ],
  };
  const xml = render(data);
  assert.match(xml, /^<mxGraphModel adaptiveColors="auto"/);
  // Labels are HTML in draw.io (html=1): HTML-escaped, then XML-escaped.
  assert.ok(xml.includes('label="Orders &amp;lt;API&amp;gt;" nodeId="api" provider="azure" service="Azure App Service" iconId="app-service" tier="compute" tooltip="Azure App Service&#10;sku: P1v3"'));
  assert.match(xml, /value="A &amp;amp; B &quot;quoted&quot; &amp;lt;title&amp;gt;"/);
  assert.match(xml, /value="R&amp;amp;W"/);
  const edgeIds = [...xml.matchAll(/<mxCell id="(edge-[^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(edgeIds).size, 2);
  assert.equal(render(data), xml, "deterministic output");
  const fallback = nodeCell(xml, "Mystery box");
  assert.ok(fallback);
  assert.match(fallback.style, /rounded=1/);
});

test("highlight marks the requested nodes", () => {
  const data = {
    title: "H",
    nodes: [
      { id: "kv", label: "Key Vault", service: "Azure Key Vault", iconId: "key-vault", tier: "security" },
      { id: "x", label: "Box", tier: "compute" },
    ],
    connections: [],
  };
  const xml = render(data, ["kv", "x"]);
  assert.match(/** @type {any} */ (nodeCell(xml, "Key Vault")).style, /imageBorder=#e11d48/);
  assert.match(/** @type {any} */ (nodeCell(xml, "Box")).style, /strokeColor=#e11d48/);
});

test("layoutPositionFromCell inverts the generator's node placement", () => {
  const data = withLayoutMetadata(
    {
      title: "Inverse",
      nodes: [
        { id: "a", label: "A", service: "Azure App Service", iconId: "app-service", tier: "compute" },
        { id: "b", label: "B", tier: "compute" },
        { id: "c", label: "C", service: "Azure SQL Database", iconId: "sql-database", tier: "data" },
      ],
      connections: [
        { from: "a", to: "b" },
        { from: "b", to: "c" },
      ],
      groups: [{ id: "g", label: "G", children: ["b", "c"] }],
    },
    null,
    registry,
  );
  const xml = render(data);
  for (const label of ["A", "B", "C"]) {
    const abs = absoluteNode(xml, label);
    assert.ok(abs);
    const id = label.toLowerCase();
    assert.deepEqual(layoutPositionFromCell(abs, true), data.layout?.nodes[id]);
  }
});

test("long chains wrap into rows", () => {
  const nodes = Array.from({ length: 14 }, (_, i) => ({ id: `n${i}`, label: `N${i}`, tier: "compute" }));
  const connections = nodes.slice(1).map((n, i) => ({ from: `n${i}`, to: n.id }));
  const layout = computeLayout({ title: "", nodes, connections }, registry);
  const ys = new Set(Object.values(layout.absPositions).map((p) => p.y));
  assert.ok(ys.size > 1);
});

test("directed cycles get one layer per node, not one per relaxation", () => {
  const nodes = Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, label: `C${i}`, tier: "compute" }));
  const connections = nodes.map((n, i) => ({ from: n.id, to: nodes[(i + 1) % nodes.length].id }));
  const layout = computeLayout({ title: "", nodes, connections }, registry);
  assert.ok(layout.layerArrays.length <= nodes.length, `${layout.layerArrays.length} layers`);
  assert.ok(layout.layerArrays.every((layer) => layer.length > 0), "no empty layers");
  const withEntry = computeLayout({ title: "", nodes: [{ id: "u", label: "U", tier: "client" }, ...nodes], connections: [{ from: "u", to: "c3" }, ...connections] }, registry);
  assert.equal(withEntry.layers.u, 0);
  assert.equal(withEntry.layers.c3, 1);
  assert.ok(withEntry.layerArrays.length <= nodes.length + 1);
});

test("preserved positions that don't overlap are kept exactly", () => {
  const data = {
    title: "",
    nodes: [
      { id: "a", label: "A", tier: "compute" },
      { id: "b", label: "B", tier: "compute" },
      { id: "c", label: "C", tier: "compute" },
    ],
    connections: [{ from: "a", to: "c" }],
    layout: { nodes: { a: { x: 40, y: 40 }, b: { x: 40, y: 130 } } },
  };
  const layout = computeLayout(data, registry);
  assert.deepEqual(layout.absPositions.a, { x: 40, y: 40 });
  assert.deepEqual(layout.absPositions.b, { x: 40, y: 130 });
  const c = layout.absPositions.c;
  for (const fixed of [layout.absPositions.a, layout.absPositions.b]) {
    const overlap = c.x < fixed.x + 140 && c.x + 140 > fixed.x && c.y < fixed.y + 74 && c.y + 74 > fixed.y;
    assert.ok(!overlap, "the new node is placed clear of preserved nodes");
  }
});

test("repaired preserved positions are re-checked until clear of every other node", () => {
  const nodes = ["a", "b", "c", "d"].map((id) => ({ id, label: id.toUpperCase(), tier: "compute" }));
  const layout = computeLayout(
    {
      title: "",
      nodes,
      connections: [],
      groups: [{ id: "g", label: "zone", type: "zone", children: ["a", "b", "c", "d"] }],
      layout: { nodes: { a: { x: 0, y: 0 }, b: { x: 100, y: 10 }, c: { x: 300, y: 30 }, d: { x: 200, y: 40 } } },
    },
    registry,
  );
  const points = Object.values(layout.absPositions);
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const [p, q] = [points[i], points[j]];
      const overlap = p.x < q.x + 140 && p.x + 140 > q.x && Math.abs(p.y - q.y) < 74;
      assert.ok(!overlap, `${JSON.stringify(p)} overlaps ${JSON.stringify(q)}`);
    }
  }
});

test("mxfile wrapper and share URL round-trip", () => {
  const xml = toMxFile(render({ title: "T", nodes: [{ id: "a", label: "A", tier: "compute" }], connections: [] }), "T");
  assert.match(xml, /^<mxfile host="architect-copilot"[^>]*><diagram id="architecture" name="T"><mxGraphModel/);
  const url = drawioShareUrl(xml);
  assert.match(url, /^https:\/\/app\.diagrams\.net\/#R/);
  const data = decodeURIComponent(url.slice("https://app.diagrams.net/#R".length));
  assert.equal(decodeURIComponent(inflateRawSync(Buffer.from(data, "base64")).toString("utf8")), xml);
});

test("ungrouped nodes around a wide group never overlap and keep their semantic order", () => {
  const data = {
    title: "RAG",
    nodes: [
      { id: "user", label: "User", tier: "client" },
      { id: "fd", label: "Front Door", service: "Azure Front Door", tier: "edge" },
      { id: "chat", label: "Chat API", service: "Azure App Service", tier: "compute" },
      { id: "ingest", label: "Ingest", service: "Azure Functions", tier: "compute" },
      { id: "blob", label: "Documents", service: "Azure Blob Storage", tier: "storage" },
      { id: "search", label: "Search", service: "Azure AI Search", tier: "ai" },
      { id: "kv", label: "Key Vault", service: "Azure Key Vault", tier: "security" },
      { id: "entra", label: "Entra ID", service: "Microsoft Entra ID", tier: "security" },
      { id: "mon", label: "App Insights", service: "Application Insights", tier: "monitoring" },
    ],
    connections: [
      { from: "user", to: "fd" },
      { from: "fd", to: "chat" },
      { from: "blob", to: "ingest" },
      { from: "ingest", to: "search" },
      { from: "chat", to: "search" },
      { from: "chat", to: "kv" },
      { from: "chat", to: "mon" },
      { from: "user", to: "entra" },
    ],
    groups: [{ id: "vnet", label: "app-vnet", type: "vnet", children: ["chat", "ingest", "blob", "search"] }],
  };
  const layout = computeLayout(data, registry);
  const ids = Object.keys(layout.absPositions);
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = layout.absPositions[ids[i]];
      const b = layout.absPositions[ids[j]];
      const overlap = a.x < b.x + 140 && a.x + 140 > b.x && a.y < b.y + 74 && a.y + 74 > b.y;
      assert.ok(!overlap, `${ids[i]} overlaps ${ids[j]}`);
    }
  }
  const box = layout.groupBounds.vnet;
  assert.ok(layout.absPositions.user.y + 74 <= box.y, "the caller stays above the group");
  assert.ok(layout.absPositions.fd.y + 74 <= box.y, "the edge service stays above the group");
  assert.ok(layout.absPositions.kv.y < layout.absPositions.mon.y, "security above monitoring");
  for (const id of ["kv", "entra", "mon"]) {
    const p = layout.absPositions[id];
    const inside = p.x < box.x + box.w && p.x + 140 > box.x && p.y < box.y + box.h && p.y + 74 > box.y;
    assert.ok(!inside, `${id} is outside the group box`);
  }
});
