// @ts-check
// Map edits made in the draw.io editor back onto the structural model. The canvas page parses the
// editor's XML with DOMParser and posts plain cells; this module is pure so it can be unit-tested.
// Generated cells carry nodeId / groupId attributes (see drawio.mjs). Cells the user creates get a
// model id derived from their label; `cellIds` remembers that mapping across saves.
import { cellId, layoutPositionFromCell } from "./drawio.mjs";
import { makeUniqueId, slugify, str } from "./util.mjs";

/**
 * @typedef {import("./model.mjs").Diagram} Diagram
 * @typedef {import("./model.mjs").DiagramNode} DiagramNode
 *
 * @typedef {Object} EditorCell
 * @property {string} id
 * @property {boolean} [vertex]
 * @property {boolean} [edge]
 * @property {string} [parent]
 * @property {string} [source]
 * @property {string} [target]
 * @property {string} [label]
 * @property {string} [style]
 * @property {number} [x]
 * @property {number} [y]
 * @property {number} [width]
 * @property {number} [height]
 * @property {Record<string, string>} [attrs]
 *
 * @typedef {Record<string, { kind: "node" | "group", id: string }>} CellIdMap
 *
 * @typedef {Object} SyncRegistry
 * @property {(image: string) => ({ provider: string, iconId: string } | undefined)} [reverseIcon]
 * @property {(node: DiagramNode) => string | undefined} [inferTier]
 * @property {(group: { id: string, label: string }) => string | undefined} [inferGroupType]
 * @property {(url: string) => boolean} [isAllowedLibraryUrl]
 *
 * @typedef {Object} SyncChanges
 * @property {string[]} added
 * @property {string[]} removed
 * @property {Array<{ id: string, from: string, to: string }>} relabeled
 * @property {string[]} moved
 * @property {string[]} connectionsAdded
 * @property {string[]} connectionsRemoved
 * @property {string[]} connectionsRelabeled
 * @property {string[]} groups
 * @property {string | null} title
 *
 * @typedef {Object} SyncResult
 * @property {Diagram} diagram
 * @property {CellIdMap} cellIds
 * @property {SyncChanges} changes
 * @property {string[]} summary
 * @property {boolean} changed
 * @property {boolean} structural  True when anything other than positions changed.
 */

const MOVE_THRESHOLD = 2;

const ENTITIES = /** @type {Record<string, string>} */ ({ nbsp: " ", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", amp: "&" });

/**
 * Plain text from a draw.io label (labels are HTML when the style has html=1). Tags are removed
 * until none remain, then entities are decoded in a single pass. The result is plain text: it is
 * stored in the model and HTML-escaped again whenever it is rendered.
 * @param {string | undefined} value
 */
export function labelText(value) {
  let text = String(value ?? "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/(div|p)>/gi, " ");
  let previous;
  do {
    previous = text;
    text = text.replace(/<[^<>]*>/g, "");
  } while (text !== previous);
  return text
    .replace(/[<>]/g, "")
    .replace(/&(nbsp|lt|gt|quot|apos|#39|amp);/g, (_, name) => ENTITIES[name])
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * @param {string | undefined} style
 * @returns {Record<string, string>}
 */
export function parseStyle(style) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const part of String(style ?? "").split(";")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    if (eq === -1) out[part] = "1";
    else out[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return out;
}

/**
 * @param {Diagram} diagram
 * @param {EditorCell[]} cells
 * @param {{ registry?: SyncRegistry, cellIds?: CellIdMap }} [options]
 * @returns {SyncResult}
 */
export function diffEditorCells(diagram, cells, options = {}) {
  const registry = options.registry ?? {};
  /** @type {CellIdMap} */
  const cellIds = { ...(options.cellIds ?? {}) };
  const byId = new Map(cells.map((c) => [c.id, c]));
  const hasTitle = Boolean(diagram.title);

  /** @param {EditorCell} cell @returns {{ x: number, y: number }} */
  const absolute = (cell) => {
    let x = cell.x ?? 0;
    let y = cell.y ?? 0;
    let parent = cell.parent ? byId.get(cell.parent) : undefined;
    let guard = 0;
    while (parent && parent.vertex && guard++ < 20) {
      x += parent.x ?? 0;
      y += parent.y ?? 0;
      parent = parent.parent ? byId.get(parent.parent) : undefined;
    }
    return { x, y };
  };

  const isGroupCell = (/** @type {EditorCell} */ c) =>
    Boolean(c.vertex && (c.attrs?.groupId || cellIds[c.id]?.kind === "group" || (!c.attrs?.nodeId && parseStyle(c.style).container === "1")));
  const isEdgeLabel = (/** @type {EditorCell} */ c) => Boolean(c.vertex && c.parent && byId.get(c.parent)?.edge);

  // Groups (a sparse group may be drawn as several cells sharing one groupId). draw.io also copies
  // groupId when a container is duplicated, so only remembered cells and the generated segment
  // cells (ids from cellId("group", "<groupId>__<k>")) belong to the group; a copy is a new group.
  /** @param {EditorCell} cell @param {string} gid */
  const isGeneratedSegment = (cell, gid) => {
    const match = /__(\d+)-[0-9a-z]+$/.exec(cell.id);
    return Boolean(match && cell.id === cellId("group", `${gid}__${match[1]}`));
  };
  const usedGroupIds = new Set((diagram.groups ?? []).map((g) => g.id));
  /** @type {Map<string, string>} cell id → group id */
  const groupOfCell = new Map();
  /** @type {Map<string, { label: string, type?: string, isNew: boolean }>} */
  const groupInfo = new Map();
  for (const cell of cells) {
    if (!isGroupCell(cell)) continue;
    const remembered = cellIds[cell.id]?.kind === "group" ? cellIds[cell.id].id : undefined;
    const attrGroup = cell.attrs?.groupId;
    let gid = remembered ?? (attrGroup && isGeneratedSegment(cell, attrGroup) ? attrGroup : undefined);
    const label = labelText(cell.label ?? cell.attrs?.label);
    let isNew = false;
    if (!gid) {
      gid = slugify(label) || "group";
      if (usedGroupIds.has(gid)) gid = makeUniqueId(gid, usedGroupIds);
      usedGroupIds.add(gid);
      cellIds[cell.id] = { kind: "group", id: gid };
      isNew = true;
    }
    groupOfCell.set(cell.id, gid);
    const existing = diagram.groups?.find((g) => g.id === gid);
    const info = groupInfo.get(gid);
    if (!info) groupInfo.set(gid, { label: label || existing?.label || gid, type: cell.attrs?.groupType || existing?.type, isNew: isNew && !existing });
    else if (label && existing && label !== existing.label) info.label = label;
  }

  // Nodes.
  const usedNodeIds = new Set(diagram.nodes.map((n) => n.id));
  /** @type {Map<string, string>} cell id → node id */
  const nodeOfCell = new Map();
  /** @type {Map<string, EditorCell>} node id → cell */
  const cellOfNode = new Map();
  /** @type {DiagramNode[]} */
  const newNodes = [];
  // draw.io copies <object> attributes when a shape is duplicated, so several cells can carry the
  // same nodeId. Remembered mappings claim first, then the originally generated cell, then the
  // first other cell; any further copy becomes a new node.
  /** @param {EditorCell} cell */
  const claimPriority = (cell) => {
    if (cellIds[cell.id]?.kind === "node") return 0;
    if (cell.attrs?.nodeId && cell.id === cellId("node", cell.attrs.nodeId)) return 1;
    return 2;
  };
  /** @type {Set<string>} */
  const claimed = new Set();
  const nodeCells = cells
    .filter((cell) => cell.vertex && cell.id !== "title" && !isGroupCell(cell) && !isEdgeLabel(cell) && cell.id !== "0" && cell.id !== "1")
    .map((cell, index) => ({ cell, index }))
    .sort((a, b) => claimPriority(a.cell) - claimPriority(b.cell) || a.index - b.index)
    .map((entry) => entry.cell);
  for (const cell of nodeCells) {
    const style = parseStyle(cell.style);
    const remembered = cellIds[cell.id]?.kind === "node" ? cellIds[cell.id].id : undefined;
    let nid = remembered ?? (cell.attrs?.nodeId && !claimed.has(cell.attrs.nodeId) ? cell.attrs.nodeId : undefined);
    if (nid) usedNodeIds.add(nid);
    else {
      const label = labelText(cell.label ?? cell.attrs?.label);
      if (!label && !style.image) continue;
      if (style.text === "1" && !style.image) continue;
      nid = slugify(label) || "node";
      if (usedNodeIds.has(nid)) nid = makeUniqueId(nid, usedNodeIds);
      usedNodeIds.add(nid);
      cellIds[cell.id] = { kind: "node", id: nid };
    }
    claimed.add(nid);
    nodeOfCell.set(cell.id, nid);
    cellOfNode.set(nid, cell);
    if (!diagram.nodes.some((n) => n.id === nid)) {
      /** @type {DiagramNode} */
      const node = { id: nid, label: labelText(cell.label ?? cell.attrs?.label) || nid };
      const image = style.image ? decodeURIComponentSafe(style.image) : "";
      const icon = image ? (registry.reverseIcon?.(style.image) ?? registry.reverseIcon?.(image)) : undefined;
      if (icon) {
        node.provider = icon.provider;
        node.iconId = icon.iconId;
      } else if (image && registry.isAllowedLibraryUrl?.(image)) {
        // A draw.io library image with no pack icon (for example from another platform): keep it.
        node.iconUrl = image;
      } else if (cell.attrs?.iconId) {
        node.iconId = cell.attrs.iconId;
        if (cell.attrs.provider) node.provider = cell.attrs.provider;
      }
      if (cell.attrs?.service) node.service = cell.attrs.service;
      const tier = cell.attrs?.tier || registry.inferTier?.(node);
      if (tier) node.tier = tier;
      newNodes.push(node);
    }
  }

  /** @type {SyncChanges} */
  const changes = { added: [], removed: [], relabeled: [], moved: [], connectionsAdded: [], connectionsRemoved: [], connectionsRelabeled: [], groups: [], title: null };

  /** @type {DiagramNode[]} */
  const nodes = [];
  for (const node of diagram.nodes) {
    const cell = cellOfNode.get(node.id);
    if (!cell) {
      changes.removed.push(node.label);
      continue;
    }
    const label = labelText(cell.label ?? cell.attrs?.label);
    if (label && label !== node.label) {
      changes.relabeled.push({ id: node.id, from: node.label, to: label });
      nodes.push({ ...node, label });
    } else {
      nodes.push({ ...node });
    }
  }
  for (const node of newNodes) {
    changes.added.push(node.label);
    nodes.push(node);
  }
  const labelOf = (/** @type {string} */ id) => nodes.find((n) => n.id === id)?.label ?? diagram.nodes.find((n) => n.id === id)?.label ?? id;

  // Layout positions from absolute geometry.
  /** @type {Record<string, { x: number, y: number }>} */
  const layoutNodes = {};
  for (const node of nodes) {
    const cell = /** @type {EditorCell} */ (cellOfNode.get(node.id));
    const abs = absolute(cell);
    const pos = layoutPositionFromCell({ x: abs.x, y: abs.y, width: cell.width ?? 0 }, hasTitle);
    layoutNodes[node.id] = pos;
    const before = diagram.layout?.nodes?.[node.id];
    if (before && (Math.abs(before.x - pos.x) > MOVE_THRESHOLD || Math.abs(before.y - pos.y) > MOVE_THRESHOLD)) changes.moved.push(node.id);
  }

  // Connections.
  /** @type {Map<string, string[]>} edge cell id → label parts from child label cells */
  const edgeLabels = new Map();
  for (const cell of cells) {
    if (!isEdgeLabel(cell)) continue;
    const text = labelText(cell.label);
    if (text) edgeLabels.set(/** @type {string} */ (cell.parent), [...(edgeLabels.get(/** @type {string} */ (cell.parent)) ?? []), text]);
  }
  /** @type {Array<{ from: string, to: string, label?: string }>} */
  const edited = [];
  for (const cell of cells) {
    if (!cell.edge) continue;
    const from = cell.source ? nodeOfCell.get(cell.source) : undefined;
    const to = cell.target ? nodeOfCell.get(cell.target) : undefined;
    if (!from || !to || from === to) continue;
    const label = [labelText(cell.label), ...(edgeLabels.get(cell.id) ?? [])].filter(Boolean).join(" ");
    edited.push(label ? { from, to, label } : { from, to });
  }
  /** @type {Array<{ from: string, to: string, label?: string }>} */
  const connections = [];
  const remaining = [...edited];
  for (const conn of diagram.connections) {
    const exact = remaining.findIndex((e) => e.from === conn.from && e.to === conn.to && (e.label ?? "") === (conn.label ?? ""));
    const loose = exact === -1 ? remaining.findIndex((e) => e.from === conn.from && e.to === conn.to) : exact;
    if (loose === -1) {
      if (nodes.some((n) => n.id === conn.from) && nodes.some((n) => n.id === conn.to)) changes.connectionsRemoved.push(`${labelOf(conn.from)} -> ${labelOf(conn.to)}`);
      continue;
    }
    const [match] = remaining.splice(loose, 1);
    if ((match.label ?? "") !== (conn.label ?? "")) changes.connectionsRelabeled.push(`${labelOf(conn.from)} -> ${labelOf(conn.to)}: ${match.label ?? "(none)"}`);
    connections.push(match);
  }
  for (const conn of remaining) {
    if (connections.some((c) => c.from === conn.from && c.to === conn.to && (c.label ?? "") === (conn.label ?? ""))) continue;
    changes.connectionsAdded.push(`${labelOf(conn.from)} -> ${labelOf(conn.to)}`);
    connections.push(conn);
  }

  // Group membership from cell parents.
  /** @type {Map<string, string[]>} */
  const members = new Map();
  for (const node of nodes) {
    const cell = /** @type {EditorCell} */ (cellOfNode.get(node.id));
    const gid = cell.parent ? groupOfCell.get(cell.parent) : undefined;
    if (gid) members.set(gid, [...(members.get(gid) ?? []), node.id]);
  }
  /** @type {import("./model.mjs").DiagramGroup[]} */
  const groups = [];
  for (const old of diagram.groups ?? []) {
    const info = groupInfo.get(old.id);
    const kids = members.get(old.id) ?? [];
    if (!info || kids.length === 0) {
      changes.groups.push(`- Group: ${old.label}`);
      continue;
    }
    const ordered = [...old.children.filter((c) => kids.includes(c)), ...kids.filter((k) => !old.children.includes(k))];
    const added = ordered.filter((c) => !old.children.includes(c));
    const left = old.children.filter((c) => !ordered.includes(c) && nodes.some((n) => n.id === c));
    if (added.length > 0) changes.groups.push(`${old.label}: + ${added.map(labelOf).join(", ")}`);
    if (left.length > 0) changes.groups.push(`${old.label}: - ${left.map(labelOf).join(", ")}`);
    if (info.label !== old.label) changes.groups.push(`Group ${old.label} renamed to ${info.label}`);
    /** @type {import("./model.mjs").DiagramGroup} */
    const group = { id: old.id, label: info.label, children: ordered };
    if (old.type) group.type = old.type;
    groups.push(group);
  }
  for (const [gid, info] of groupInfo) {
    if (!info.isNew) continue;
    const kids = members.get(gid) ?? [];
    if (kids.length === 0) continue;
    /** @type {import("./model.mjs").DiagramGroup} */
    const group = { id: gid, label: info.label, children: kids };
    const type = info.type || registry.inferGroupType?.({ id: gid, label: info.label });
    if (type) group.type = type;
    changes.groups.push(`+ Group: ${info.label} (${kids.map(labelOf).join(", ")})`);
    groups.push(group);
  }

  const titleCell = byId.get("title");
  const title = titleCell ? labelText(titleCell.label) || diagram.title : diagram.title;
  if (title !== diagram.title) changes.title = title;

  /** @type {Diagram} */
  const next = { title, nodes, connections };
  if (groups.length > 0) next.groups = groups;
  next.layout = { nodes: layoutNodes };

  const summary = [
    ...changes.added.map((l) => `+ ${l}`),
    ...changes.removed.map((l) => `- ${l}`),
    ...changes.relabeled.map((r) => `${r.from} renamed to ${r.to}`),
    ...changes.connectionsAdded.map((c) => `+ ${c}`),
    ...changes.connectionsRemoved.map((c) => `- ${c}`),
    ...changes.connectionsRelabeled.map((c) => `~ ${c}`),
    ...changes.groups,
    ...(changes.title ? [`Title: ${changes.title}`] : []),
  ];
  const structural = summary.length > 0;
  if (changes.moved.length > 0) summary.push(`Moved: ${changes.moved.map(labelOf).join(", ")}`);
  return { diagram: next, cellIds, changes, summary, changed: summary.length > 0, structural };
}

/** @param {string} value */
function decodeURIComponentSafe(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Merge two change summaries (user edits accumulate until the agent writes the next version).
 * @param {string[]} previous
 * @param {string[]} next
 */
export function mergeSummaries(previous, next) {
  const moved = [...previous, ...next].filter((l) => l.startsWith("Moved: "));
  const other = [...new Set([...previous, ...next].filter((l) => !l.startsWith("Moved: ")))];
  const movedNames = [...new Set(moved.flatMap((l) => l.slice(7).split(", ")).map((s) => str(s)).filter(Boolean))];
  return movedNames.length > 0 ? [...other, `Moved: ${movedNames.join(", ")}`] : other;
}

