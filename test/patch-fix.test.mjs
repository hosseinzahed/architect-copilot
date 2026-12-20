// @ts-check
// Patch and fix tests, ported from archiverge (MIT) diagramTool.test.ts and diagramFix.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importExt } from "./helpers.mjs";

const { applyDiagramPatch, summarizePatchOperations } = await importExt("lib/core/patch.mjs");
const { fixDiagram } = await importExt("lib/core/fix.mjs");
const { getDefaultRegistry } = await importExt("lib/providers/index.mjs");

const registry = getDefaultRegistry();
const current = {
  title: "App",
  nodes: [
    { id: "a", label: "A" },
    { id: "b", label: "B" },
  ],
  connections: [{ from: "a", to: "b" }],
};

test("patch: errors without current data", () => {
  const out = applyDiagramPatch(null, [{ op: "add_node", node: { id: "x", label: "X" } }]);
  assert.equal(out.ok, false);
  assert.match(out.error, /No current diagram/);
});

test("patch: rejects a stale base version", () => {
  const out = applyDiagramPatch(current, [{ op: "add_node", node: { id: "x", label: "X" } }], { currentVersion: 3, baseVersion: 1 });
  assert.equal(out.ok, false);
  assert.match(out.error, /Stale diagram patch/);
});

test("patch: adds, removes and updates nodes", () => {
  const added = applyDiagramPatch(current, [{ op: "add_node", node: { id: "c", label: "C", properties: { sku: "S1" } } }]);
  assert.ok(added.ok);
  assert.equal(added.data.nodes.length, 3);
  assert.deepEqual(added.data.nodes[2].properties, { sku: "S1" });

  const removed = applyDiagramPatch({ ...current, groups: [{ id: "g", label: "G", children: ["a"] }], layout: { nodes: { a: { x: 1, y: 1 } } } }, [
    { op: "remove_node", id: "a" },
  ]);
  assert.ok(removed.ok);
  assert.deepEqual(
    removed.data.nodes.map((/** @type {any} */ n) => n.id),
    ["b"],
  );
  assert.equal(removed.data.connections.length, 0);
  assert.equal(removed.data.groups, undefined, "empty groups are dropped");
  assert.deepEqual(removed.data.layout?.nodes, {});

  const updated = applyDiagramPatch(current, [{ op: "update_node", id: "a", node: { label: "Alpha", service: "Azure Functions", tier: "compute" } }]);
  assert.ok(updated.ok);
  assert.deepEqual(updated.data.nodes[0], { id: "a", label: "Alpha", service: "Azure Functions", tier: "compute" });
});

test("patch: update_node can clear fields with null", () => {
  const base = { title: "x", nodes: [{ id: "a", label: "A", iconId: "app-service", service: "Azure App Service" }], connections: [] };
  const out = applyDiagramPatch(base, [{ op: "update_node", id: "a", node: { iconId: null } }]);
  assert.ok(out.ok);
  assert.equal(out.data.nodes[0].iconId, undefined);
});

test("patch: connection and group operations", () => {
  const out = applyDiagramPatch(current, [
    { op: "add_node", node: { id: "c", label: "C" } },
    { op: "add_connection", connection: { from: "b", to: "c", label: "Events" } },
    { op: "update_connection", index: 0, connection: { from: "a", to: "b", label: "HTTPS" } },
    { op: "add_group", group: { id: "g", label: "Backend", children: ["b", "c"] } },
    { op: "update_group", id: "g", group: { label: "Backend services", type: "zone" } },
  ]);
  assert.ok(out.ok);
  assert.deepEqual(out.data.connections, [
    { from: "a", to: "b", label: "HTTPS" },
    { from: "b", to: "c", label: "Events" },
  ]);
  assert.deepEqual(out.data.groups, [{ id: "g", label: "Backend services", children: ["b", "c"], type: "zone" }]);

  const removed = applyDiagramPatch(out.data, [
    { op: "remove_connection", connection: { from: "b", to: "c" } },
    { op: "remove_group", id: "g" },
  ]);
  assert.ok(removed.ok);
  assert.equal(removed.data.connections.length, 1);
  assert.equal(removed.data.groups, undefined);
});

test("patch: rejects no-ops, unknown ops and broken references", () => {
  const noop = applyDiagramPatch(current, [{ op: "add_connection", connection: { from: "a", to: "b" } }]);
  assert.equal(noop.ok, false);
  assert.equal(noop.error, "Patch did not change the diagram");
  const same = applyDiagramPatch(current, [{ op: "update_node", id: "a", node: { label: "A" } }]);
  assert.equal(same.ok, false);
  assert.match(applyDiagramPatch(current, [{ op: "frobnicate" }]).error, /Unsupported patch operation/);
  assert.match(applyDiagramPatch(current, [{ op: "add_connection", connection: { from: "a", to: "zzz" } }]).error, /missing node/);
  assert.match(applyDiagramPatch(current, [{ op: "add_node", node: { id: "a", label: "Again" } }]).error, /already exists/);
});

test("patch summary: adds, removes, renames and swaps", () => {
  const updated = {
    title: "App",
    nodes: [
      { id: "a", label: "A", service: "Azure Container Apps" },
      { id: "c", label: "Cache" },
    ],
    connections: [],
  };
  const before = { ...current, nodes: [{ id: "a", label: "A", service: "Azure App Service" }, current.nodes[1]] };
  const lines = summarizePatchOperations(
    [
      { op: "add_node", node: { id: "c", label: "Cache" } },
      { op: "remove_node", id: "b" },
      { op: "update_node", id: "a", node: { service: "Azure Container Apps" } },
      { op: "remove_connection", index: 0 },
    ],
    { currentData: before, updatedData: updated },
  );
  assert.deepEqual(lines, ["+ Cache", "- B", "A: Azure App Service -> Azure Container Apps", "- A -> B"]);
});

test("patch summary caps lines with an overflow note", () => {
  const ops = Array.from({ length: 8 }, (_, i) => ({ op: "add_node", node: { id: `n${i}`, label: `N${i}` } }));
  const lines = summarizePatchOperations(ops, { maxLines: 4 });
  assert.equal(lines.length, 5);
  assert.match(lines[4], /4 more adjustments/);
});

test("fix: reports no_diagram when data is missing", () => {
  const result = fixDiagram(null);
  assert.equal(result.status, "no_diagram");
  assert.equal(result.data, null);
});

test("fix: drops self-loops, duplicates and dangling edges", () => {
  const result = fixDiagram(
    {
      title: "x",
      nodes: [
        { id: "a", label: "A", tier: "compute" },
        { id: "b", label: "B", tier: "compute" },
      ],
      connections: [
        { from: "a", to: "a" },
        { from: "a", to: "b" },
        { from: "a", to: "b" },
        { from: "a", to: "ghost" },
      ],
    },
    { registry },
  );
  assert.equal(result.data?.connections.length, 1);
  assert.ok(result.issues.some((i) => i.includes("same node on both ends")));
  assert.ok(result.issues.some((i) => i.includes("Duplicate connection")));
  assert.ok(result.issues.some((i) => i.includes("missing node")));
});

test("fix: infers tiers, providers and icons from services", () => {
  const result = fixDiagram({ title: "x", nodes: [{ id: "kv", label: "Vault", service: "Azure Key Vault" }], connections: [] }, { registry });
  assert.deepEqual(result.data?.nodes[0], { id: "kv", label: "Vault", service: "Azure Key Vault", provider: "azure", iconId: "key-vault", tier: "security" });
});

test("fix: repairs unknown icon ids and drops disallowed icon URLs", () => {
  const result = fixDiagram(
    {
      title: "x",
      nodes: [
        { id: "api", label: "API", service: "Azure App Service", iconId: "appservice", tier: "compute" },
        { id: "y", label: "Thing", iconId: "nope", iconUrl: "https://evil.example.com/x.svg", tier: "compute" },
      ],
      connections: [],
    },
    { registry },
  );
  assert.equal(result.data?.nodes[0].iconId, "app-service");
  assert.equal(result.data?.nodes[1].iconId, undefined);
  assert.equal(result.data?.nodes[1].iconUrl, undefined);
});

test("fix: renames duplicate node ids and remaps references", () => {
  const result = fixDiagram(
    {
      title: "x",
      nodes: [
        { id: "n", label: "First", tier: "compute" },
        { id: "n", label: "Second", tier: "compute" },
      ],
      connections: [],
    },
    { registry },
  );
  const ids = result.data?.nodes.map((/** @type {any} */ n) => n.id) ?? [];
  assert.equal(new Set(ids).size, 2);
  assert.ok(result.issues.some((i) => i.includes("Duplicate node id 'n'")));
});

test("fix: routes a client through an edge service before the app", () => {
  const result = fixDiagram(
    {
      title: "x",
      nodes: [
        { id: "user", label: "User", tier: "client" },
        { id: "fd", label: "Front Door", service: "Azure Front Door", tier: "edge", properties: { waf: "Prevention" } },
        { id: "app", label: "Web App", service: "Azure App Service", tier: "compute" },
      ],
      connections: [{ from: "user", to: "app" }],
    },
    { registry },
  );
  const conns = result.data?.connections ?? [];
  assert.ok(conns.some((/** @type {any} */ c) => c.from === "user" && c.to === "fd"));
  assert.ok(conns.some((/** @type {any} */ c) => c.from === "fd" && c.to === "app" && c.label === "Protected HTTPS"));
  assert.ok(!conns.some((/** @type {any} */ c) => c.from === "user" && c.to === "app"));
  const noWaf = fixDiagram(
    {
      title: "x",
      nodes: [
        { id: "user", label: "User", tier: "client" },
        { id: "fd", label: "Front Door", service: "Azure Front Door", tier: "edge" },
        { id: "app", label: "Web App", service: "Azure App Service", tier: "compute" },
      ],
      connections: [{ from: "user", to: "app" }],
    },
    { registry },
  );
  assert.ok(noWaf.data?.connections.some((/** @type {any} */ c) => c.from === "fd" && c.to === "app" && c.label === "HTTPS"), "no WAF policy, no protected label");
});

test("fix: never inserts a gateway that already fronts another app", () => {
  const result = fixDiagram(
    {
      title: "x",
      nodes: [
        { id: "user", label: "User", tier: "client" },
        { id: "apim", label: "APIM", service: "Azure API Management", tier: "edge" },
        { id: "a", label: "App A", service: "Azure App Service", tier: "compute" },
        { id: "b", label: "App B", service: "Azure App Service", tier: "compute" },
      ],
      connections: [
        { from: "user", to: "apim" },
        { from: "apim", to: "a" },
        { from: "user", to: "b" },
      ],
    },
    { registry },
  );
  const conns = result.data?.connections ?? [];
  assert.ok(conns.some((/** @type {any} */ c) => c.from === "user" && c.to === "b"), "direct edge kept");
  assert.ok(!conns.some((/** @type {any} */ c) => c.from === "apim" && c.to === "b"));
  assert.ok(result.issues.some((/** @type {string} */ i) => i.includes("App B") && i.includes("Review")));
});

test("fix: a single unused gateway fronts only one of several directly called apps", () => {
  const result = fixDiagram(
    {
      title: "x",
      nodes: [
        { id: "user", label: "User", tier: "client" },
        { id: "apim", label: "APIM", service: "Azure API Management", tier: "edge" },
        { id: "a", label: "App A", service: "Azure App Service", tier: "compute" },
        { id: "b", label: "App B", service: "Azure App Service", tier: "compute" },
      ],
      connections: [
        { from: "user", to: "a" },
        { from: "user", to: "b" },
      ],
    },
    { registry },
  );
  const conns = result.data?.connections ?? [];
  assert.ok(conns.some((/** @type {any} */ c) => c.from === "apim" && c.to === "a"));
  assert.ok(!conns.some((/** @type {any} */ c) => c.from === "apim" && c.to === "b"), "the gateway now fronts App A");
  assert.ok(conns.some((/** @type {any} */ c) => c.from === "user" && c.to === "b"));
});

test("fix: does not route clients through non-entry edge services", () => {
  const result = fixDiagram(
    {
      title: "x",
      nodes: [
        { id: "user", label: "User", tier: "client" },
        { id: "pe", label: "Private Endpoint", service: "Azure Private Endpoint", tier: "edge" },
        { id: "app", label: "Web App", service: "Azure App Service", tier: "compute" },
      ],
      connections: [{ from: "user", to: "app" }],
    },
    { registry },
  );
  assert.deepEqual(result.data?.connections, [{ from: "user", to: "app" }]);
});

test("fix: infers group types, clears unknown types and drops empty or duplicate membership", () => {
  const result = fixDiagram(
    {
      title: "x",
      nodes: [
        { id: "a", label: "A", tier: "compute" },
        { id: "b", label: "B", tier: "compute" },
      ],
      connections: [],
      groups: [
        { id: "vnet-1", label: "Production VNet", children: ["a"] },
        { id: "empty", label: "Empty", children: ["ghost"] },
        { id: "odd", label: "Odd", type: "galaxy", children: ["b", "a"] },
      ],
    },
    { registry },
  );
  assert.deepEqual(result.data?.groups, [
    { id: "vnet-1", label: "Production VNet", children: ["a"], type: "vnet" },
    { id: "odd", label: "Odd", children: ["b"] },
  ]);
  assert.ok(result.issues.some((i) => i.includes("unknown type 'galaxy'")));
});

test("fix: keeps layout when resetLayout is false", () => {
  const result = fixDiagram(
    { title: "x", nodes: [{ id: "a", label: "A", tier: "compute" }], connections: [], layout: { nodes: { a: { x: 1, y: 2 } } } },
    { registry, resetLayout: false },
  );
  assert.equal(result.status, "clean");
  assert.deepEqual(result.data?.layout, { nodes: { a: { x: 1, y: 2 } } });
});
