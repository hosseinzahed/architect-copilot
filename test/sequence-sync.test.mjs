// @ts-check
// Sequence tests (ported behavior from archiverge mermaid.ts) and editor-sync diff tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importExt } from "./helpers.mjs";

const { generateMermaidSequence, validateMermaidSequence, sanitizeMermaidText, sequenceMarkdown } = await importExt("lib/core/sequence.mjs");
const { diffEditorCells, labelText, mergeSummaries } = await importExt("lib/core/sync.mjs");
const { generateDrawioXml } = await importExt("lib/core/drawio.mjs");
const { withLayoutMetadata } = await importExt("lib/core/layout.mjs");
const { getDefaultRegistry } = await importExt("lib/providers/index.mjs");

const registry = getDefaultRegistry();

test("sequence: participants follow the flow from entry points", () => {
  const out = generateMermaidSequence(
    "Orders: v1",
    [
      { id: "db", label: "DB" },
      { id: "api", label: "Order API (v2)" },
      { id: "user", label: "User" },
    ],
    [
      { from: "user", to: "api", label: "POST /orders" },
      { from: "api", to: "db", label: "INSERT; commit" },
      { from: "api", to: "api" },
      { from: "user", to: "ghost" },
    ],
  );
  const lines = out.split("\n");
  assert.equal(lines[0], "```mermaid");
  assert.equal(lines[2], "    title Orders v1");
  assert.deepEqual(
    lines.filter((l) => l.includes("participant")),
    ['    participant user as "User"', '    participant api as "Order API v2"', '    participant db as "DB"'],
  );
  assert.ok(lines.includes("    user->>api: POST /orders"));
  assert.ok(lines.includes("    api->>db: INSERT commit"));
  assert.ok(validateMermaidSequence(out));
});

test("sequence: messages follow the flow, not the connection array order", () => {
  const out = generateMermaidSequence(
    "Flow",
    [
      { id: "user", label: "User" },
      { id: "api", label: "API" },
      { id: "db", label: "DB" },
    ],
    [
      { from: "api", to: "db", label: "query" },
      { from: "user", to: "api", label: "request" },
    ],
  );
  const messages = out.split("\n").filter((l) => l.includes("->>"));
  assert.deepEqual(messages, ["    user->>api: request", "    api->>db: query"]);
  // A response edge closes a cycle; it still follows the request that leads to it.
  const cycle = generateMermaidSequence(
    "Cycle",
    [
      { id: "user", label: "User" },
      { id: "api", label: "API" },
      { id: "db", label: "DB" },
    ],
    [
      { from: "db", to: "api", label: "rows" },
      { from: "user", to: "api", label: "request" },
      { from: "api", to: "db", label: "query" },
    ],
  );
  assert.deepEqual(
    cycle.split("\n").filter((l) => l.includes("->>")),
    ["    user->>api: request", "    api->>db: query", "    db->>api: rows"],
  );
});

test("sequence: caps participants, handles no edges, and sanitizes", () => {
  const nodes = Array.from({ length: 14 }, (_, i) => ({ id: `n-${i}`, label: `N${i}` }));
  const chain = nodes.slice(1).map((n, i) => ({ from: `n-${i}`, to: n.id }));
  const capped = generateMermaidSequence("Big", nodes, chain);
  assert.equal(capped.split("\n").filter((l) => l.includes("participant")).length, 10);
  const lonely = generateMermaidSequence("Solo", [{ id: "a", label: "A" }], []);
  assert.match(lonely, /Note over a: No connections provided/);
  assert.equal(sanitizeMermaidText('a"b;c#d{e}f(g)h<i>j:k\nl'), "a b c d e f g h i j k l");
  assert.equal(validateMermaidSequence("```mermaid\ngraph TD\n```"), false);
});

test("sequence markdown wraps the block and requires nodes", () => {
  assert.equal(sequenceMarkdown(null), null);
  const md = sequenceMarkdown({ title: "T", nodes: [{ id: "a", label: "A" }], connections: [] }, { version: 4 });
  assert.match(String(md), /^# Sequence: T/);
  assert.match(String(md), /version 4/);
  assert.match(String(md), /```mermaid\nsequenceDiagram/);
});

/**
 * Minimal mxGraph XML → EditorCell[] (mirrors what the canvas page does with DOMParser).
 * @param {string} xml
 */
function parseCells(xml) {
  /** @type {any[]} */
  const cells = [];
  const re = /<object ([^>]*)><mxCell ([^>]*)>(<mxGeometry [^>]*\/>)?<\/mxCell><\/object>|<mxCell ([^>]*?)(?:\/>|>(<mxGeometry [^>]*\/>)?<\/mxCell>)/g;
  const attrs = (/** @type {string} */ s) => Object.fromEntries([...s.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2].replace(/&#10;/g, "\n").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")]));
  let m;
  while ((m = re.exec(xml)) !== null) {
    const obj = m[1] ? attrs(m[1]) : null;
    const cell = attrs(m[2] ?? m[4] ?? "");
    const geo = attrs(m[3] ?? m[5] ?? "");
    const id = obj?.id ?? cell.id;
    cells.push({
      id,
      vertex: cell.vertex === "1",
      edge: cell.edge === "1",
      parent: cell.parent,
      source: cell.source,
      target: cell.target,
      label: obj ? obj.label : cell.value,
      style: cell.style,
      x: geo.x ? Number(geo.x) : undefined,
      y: geo.y ? Number(geo.y) : undefined,
      width: geo.width ? Number(geo.width) : undefined,
      height: geo.height ? Number(geo.height) : undefined,
      attrs: obj ?? undefined,
    });
  }
  return cells;
}

const base = withLayoutMetadata(
  {
    title: "Shop",
    nodes: [
      { id: "user", label: "User", tier: "client" },
      { id: "api", label: "API", provider: "azure", service: "Azure App Service", iconId: "app-service", tier: "compute" },
      { id: "db", label: "DB", provider: "azure", service: "Azure SQL Database", iconId: "sql-database", tier: "data" },
    ],
    connections: [
      { from: "user", to: "api", label: "HTTPS" },
      { from: "api", to: "db" },
    ],
    groups: [{ id: "vnet", label: "app-vnet", type: "vnet", children: ["api", "db"] }],
  },
  null,
  registry,
);

test("sync: unchanged editor XML produces no changes", () => {
  const cells = parseCells(generateDrawioXml(base, { registry }));
  const result = diffEditorCells(base, cells, { registry });
  assert.equal(result.changed, false, result.summary.join("\n"));
  assert.deepEqual(result.diagram.layout, base.layout);
  assert.deepEqual(result.diagram.groups, base.groups);
});

test("sync: relabels, moves, removals, new shapes and re-wiring", () => {
  const cells = parseCells(generateDrawioXml(base, { registry }));
  const api = cells.find((c) => c.attrs?.nodeId === "api");
  api.label = "Orders <b>API</b>";
  api.x += 100;
  const db = cells.find((c) => c.attrs?.nodeId === "db");
  const withoutDb = cells.filter((c) => c !== db && c.source !== db.id && c.target !== db.id);
  const cosmosImage = registry.resolveShape({ id: "c", label: "c", provider: "azure", iconId: "cosmos-db" })?.uri;
  withoutDb.push({ id: "user-1", vertex: true, parent: "1", label: "Cosmos", style: `shape=image;image=${cosmosImage};`, x: 600, y: 300, width: 50, height: 50 });
  withoutDb.push({ id: "user-2", edge: true, parent: "1", source: api.id, target: "user-1", label: "" });
  withoutDb.push({ id: "user-3", vertex: true, parent: "user-2", label: "Writes", style: "edgeLabel;html=1;" });
  const result = diffEditorCells(base, withoutDb, { registry });
  assert.ok(result.structural);
  assert.deepEqual(result.changes.removed, ["DB"]);
  assert.deepEqual(result.changes.added, ["Cosmos"]);
  assert.deepEqual(result.changes.relabeled, [{ id: "api", from: "API", to: "Orders API" }]);
  assert.deepEqual(result.changes.moved, ["api"]);
  const cosmos = result.diagram.nodes.find((n) => n.id === "cosmos");
  assert.deepEqual(cosmos, { id: "cosmos", label: "Cosmos", provider: "azure", iconId: "cosmos-db", tier: "data" });
  assert.deepEqual(result.diagram.connections, [
    { from: "user", to: "api", label: "HTTPS" },
    { from: "api", to: "cosmos", label: "Writes" },
  ]);
  assert.deepEqual(result.cellIds["user-1"], { kind: "node", id: "cosmos" });
  assert.deepEqual(result.diagram.groups, [{ id: "vnet", label: "app-vnet", children: ["api"], type: "vnet" }]);
  assert.ok(result.summary.includes("+ Cosmos"));
  assert.ok(result.summary.includes("- DB"));
  assert.ok(result.summary.includes("API renamed to Orders API"));

  // A second save of the same editor state keeps the user-created node's id stable.
  const nextBase = result.diagram;
  const again = diffEditorCells(nextBase, withoutDb, { registry, cellIds: result.cellIds });
  assert.equal(again.structural, false, again.summary.join("\n"));
});

test("sync: moving a node into another container changes group membership", () => {
  const cells = parseCells(generateDrawioXml(base, { registry }));
  const user = cells.find((c) => c.attrs?.nodeId === "user");
  const group = cells.find((c) => c.attrs?.groupId === "vnet");
  user.parent = group.id;
  user.x = 10;
  user.y = 40;
  const result = diffEditorCells(base, cells, { registry });
  assert.deepEqual(result.diagram.groups?.[0].children, ["api", "db", "user"]);
  assert.ok(result.summary.some((l) => l.startsWith("app-vnet: + User")));
});

test("sync: a shape duplicated in draw.io becomes a new node and keeps the original in place", () => {
  const cells = parseCells(generateDrawioXml(base, { registry }));
  const api = cells.find((c) => c.attrs?.nodeId === "api");
  const copy = { ...api, id: "dup-1", attrs: { ...api.attrs }, x: api.x + 300 };
  const result = diffEditorCells(base, [...cells, copy], { registry });
  assert.ok(result.structural);
  assert.deepEqual(result.changes.added, ["API"]);
  assert.deepEqual(result.changes.moved, []);
  assert.deepEqual(result.diagram.layout?.nodes.api, base.layout?.nodes.api);
  const added = result.diagram.nodes.find((n) => n.id === "api-2");
  assert.deepEqual(added, { id: "api-2", label: "API", provider: "azure", iconId: "app-service", service: "Azure App Service", tier: "compute" });
  assert.deepEqual(result.cellIds["dup-1"], { kind: "node", id: "api-2" });
  // The copy listed before the original still maps to the new id on the next save.
  const again = diffEditorCells(result.diagram, [copy, ...cells], { registry, cellIds: result.cellIds });
  assert.equal(again.structural, false, again.summary.join("\n"));
});

test("sync: a duplicated container becomes a new group instead of merging into the original", () => {
  const cells = parseCells(generateDrawioXml(base, { registry }));
  const group = cells.find((c) => c.attrs?.groupId === "vnet");
  const copy = { ...group, id: "dup-group", attrs: { ...group.attrs }, y: group.y + 400 };
  const user = cells.find((c) => c.attrs?.nodeId === "user");
  user.parent = copy.id;
  user.x = 10;
  user.y = 40;
  const result = diffEditorCells(base, [...cells, copy], { registry });
  const groups = result.diagram.groups ?? [];
  assert.deepEqual(
    groups.map((g) => [g.id, g.children]),
    [
      ["vnet", ["api", "db"]],
      ["app-vnet", ["user"]],
    ],
  );
  assert.equal(groups[1].type, "vnet");
  assert.deepEqual(result.cellIds["dup-group"], { kind: "group", id: "app-vnet" });
});

test("sync: a draw.io library image without a pack icon is kept as iconUrl", () => {
  const cells = parseCells(generateDrawioXml(base, { registry }));
  const url = "img/lib/mscae/Some_Unknown_Thing.svg";
  cells.push({ id: "lib-1", vertex: true, parent: "1", label: "Thing", style: `image;html=1;image=${url};`, x: 700, y: 300, width: 50, height: 50 });
  cells.push({ id: "bad-1", vertex: true, parent: "1", label: "Bad", style: "image;html=1;image=https://evil.example.com/x.svg;", x: 900, y: 300, width: 50, height: 50 });
  const result = diffEditorCells(base, cells, { registry });
  assert.equal(result.diagram.nodes.find((n) => n.id === "thing")?.iconUrl, url);
  assert.equal(result.diagram.nodes.find((n) => n.id === "bad")?.iconUrl, undefined);
});

test("sync: labels with HTML-special characters round-trip unchanged", () => {
  const special = withLayoutMetadata(
    {
      title: 'Q&A <beta> "x"',
      nodes: [
        { id: "a", label: "Orders <API>", tier: "compute" },
        { id: "b", label: "R&D <script>alert(1)</script>", tier: "data" },
      ],
      connections: [{ from: "a", to: "b", label: "read & write" }],
      groups: [{ id: "g", label: "<b>zone</b> & co", children: ["a", "b"] }],
    },
    null,
    registry,
  );
  const result = diffEditorCells(special, parseCells(generateDrawioXml(special, { registry })), { registry });
  assert.equal(result.changed, false, result.summary.join("\n"));
});

test("sync helpers", () => {
  assert.equal(labelText("A<br>B&nbsp;&amp;&nbsp;<i>C</i>"), "A B & C");
  assert.equal(labelText("x<<b>script>alert(1)<</b>/script>y"), "xalert(1)y", "nested tags leave no fragments");
  assert.equal(labelText("&amp;lt;b&amp;gt;"), "&lt;b&gt;", "entities are decoded once");
  assert.equal(labelText("&lt;script&gt;"), "<script>", "escaped text stays text");
  assert.deepEqual(mergeSummaries(["+ A", "Moved: X"], ["+ A", "- B", "Moved: Y, X"]), ["+ A", "- B", "Moved: X, Y"]);
});
