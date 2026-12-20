// @ts-check
// Deterministic Sugiyama-style layered layout for structural diagrams.
// Ported from archiverge (MIT, https://github.com/hosseinzahed/archiverge)
// src/renderer/src/utils/drawioGenerator.ts: computeLayout / withLayoutMetadata.
// Provider-agnostic: categories and network semantics come from the provider registry.
import { LAYER_ORDER } from "./model.mjs";

export const NODE_W = 140;
export const NODE_H = 50;
export const ICON_SIZE = 50;
export const H_GAP = 32;
export const V_GAP = 40;
export const GROUP_PAD = 16;
export const LABEL_H = 24;
export const NODE_LABEL_H = 24;
export const NODE_FOOTPRINT_H = NODE_H + NODE_LABEL_H;
export const LAYER_GAP = NODE_W + H_GAP * 2;
export const GROUP_SEP = 18;
export const ORIGIN = 40;
export const TITLE_OFFSET = 60;
const GROUP_SPLIT_LAYER_GAP = 2;
const SEMANTIC_ROW_GAP = 36;
const WRAP_ROW_GAP = 60;
const UNGROUPED = "__ungrouped__";

/**
 * @typedef {import("./model.mjs").Diagram} Diagram
 * @typedef {import("./model.mjs").DiagramNode} DiagramNode
 * @typedef {import("./model.mjs").DiagramGroup} DiagramGroup
 * @typedef {{ x: number, y: number }} Point
 * @typedef {{ x: number, y: number, w: number, h: number }} Rect
 *
 * @typedef {Object} LayoutRegistry
 * @property {(node: DiagramNode) => string | undefined} [categoryOf]
 * @property {(group: { id: string, label: string, type?: string }) => boolean} [isNetworkGroup]
 *
 * @typedef {Object} GroupCluster
 * @property {string} key
 * @property {string} groupId
 * @property {string} label
 * @property {string} [type]
 * @property {string[]} children
 * @property {number} x
 * @property {number} y
 * @property {number} w
 * @property {number} h
 *
 * @typedef {Object} LayoutResult
 * @property {Record<string, Point>} absPositions   Absolute positions of every node's layout cell.
 * @property {Record<string, Point>} relPositions   Positions relative to the node's group cluster.
 * @property {Record<string, Rect>} groupBounds     Group bounding boxes (before sparse splitting).
 * @property {GroupCluster[]} groupClusters         Visual group containers (sparse groups may split).
 * @property {Record<string, string>} nodeClusterKeys
 * @property {Record<string, number>} layers
 * @property {string[][]} layerArrays
 */

/** @param {Point} a @param {Point} b */
function overlaps(a, b) {
  return a.x < b.x + NODE_W && a.x + NODE_W > b.x && a.y < b.y + NODE_FOOTPRINT_H && a.y + NODE_FOOTPRINT_H > b.y;
}

/** @param {{ x: number }} a @param {{ x: number }} b */
function horizontallyOverlaps(a, b) {
  return a.x < b.x + NODE_W && a.x + NODE_W > b.x;
}

/** @param {{ id: string, label: string, type?: string }} group */
function defaultIsNetworkGroup(group) {
  return /\b(vnet|vpc|virtual network|network|subnet)\b/.test(`${group.type ?? ""} ${group.id} ${group.label}`.toLowerCase());
}

/**
 * @param {DiagramNode} node
 * @param {LayoutRegistry} registry
 */
function nodeLayerOrder(node, registry) {
  const tier = node.tier?.trim().toLowerCase();
  if (tier && LAYER_ORDER[tier] !== undefined) return LAYER_ORDER[tier];
  const category = registry.categoryOf?.(node);
  if (category && LAYER_ORDER[category] !== undefined) return LAYER_ORDER[category];
  return undefined;
}

/** @param {Point[]} positions @returns {Rect} */
function boundsForNodePositions(positions) {
  const minX = Math.min(...positions.map((p) => p.x));
  const minY = Math.min(...positions.map((p) => p.y));
  const maxX = Math.max(...positions.map((p) => p.x));
  const maxY = Math.max(...positions.map((p) => p.y));
  return {
    x: minX - GROUP_PAD,
    y: minY - GROUP_PAD - LABEL_H,
    w: maxX - minX + NODE_W + GROUP_PAD * 2,
    h: maxY - minY + NODE_FOOTPRINT_H + GROUP_PAD * 2 + LABEL_H,
  };
}

/**
 * Compute node and group positions. Positions in `diagram.layout.nodes` are kept (user or previous
 * placements); every other node is placed by the layered algorithm and pushed clear of overlaps.
 * @param {Diagram} diagram
 * @param {LayoutRegistry} [registry]
 * @returns {LayoutResult}
 */
export function computeLayout(diagram, registry = {}) {
  const nodes = diagram.nodes;
  const connections = diagram.connections ?? [];
  const groups = diagram.groups ?? [];
  const isNetworkGroup = registry.isNetworkGroup ?? defaultIsNetworkGroup;

  /** @type {Map<string, string[]>} */
  const outMap = new Map();
  /** @type {Map<string, string[]>} */
  const inMap = new Map();
  const nodeIds = new Set();
  for (const n of nodes) {
    outMap.set(n.id, []);
    inMap.set(n.id, []);
    nodeIds.add(n.id);
  }
  for (const c of connections) {
    if (nodeIds.has(c.from) && nodeIds.has(c.to)) {
      outMap.get(c.from)?.push(c.to);
      inMap.get(c.to)?.push(c.from);
    }
  }

  /** @type {Map<string, string>} */
  const n2g = new Map();
  for (const g of groups) for (const childId of g.children) if (nodeIds.has(childId)) n2g.set(childId, g.id);
  const gidOf = (/** @type {string} */ id) => n2g.get(id) ?? UNGROUPED;

  // Step 1: layer assignment via longest path. Cycles are broken first by dropping DFS back edges
  // (starting from sources), so a cycle adds one layer per node instead of growing without bound.
  /** @type {Map<string, number>} */
  const layerMap = new Map();
  const inDegree = (/** @type {string} */ id) => inMap.get(id)?.length ?? 0;
  let sources = nodes.filter((n) => inDegree(n.id) === 0).map((n) => n.id);
  if (sources.length === 0 && nodes.length > 0) {
    const minIn = Math.min(...nodes.map((n) => inDegree(n.id)));
    sources = nodes.filter((n) => inDegree(n.id) === minIn).map((n) => n.id);
  }
  /** @type {Map<string, string[]>} */
  const dagOut = new Map(nodes.map((n) => [n.id, []]));
  {
    /** @type {Map<string, number>} 1 = on the DFS stack, 2 = finished */
    const color = new Map();
    for (const root of [...sources, ...nodes.map((n) => n.id)]) {
      if (color.has(root)) continue;
      color.set(root, 1);
      /** @type {Array<[string, number]>} */
      const stack = [[root, 0]];
      while (stack.length > 0) {
        const top = stack[stack.length - 1];
        const outs = outMap.get(top[0]) ?? [];
        if (top[1] >= outs.length) {
          color.set(top[0], 2);
          stack.pop();
          continue;
        }
        const target = outs[top[1]++];
        const state = color.get(target);
        if (state === 1) continue; // back edge: closes a cycle
        dagOut.get(top[0])?.push(target);
        if (state === undefined) {
          color.set(target, 1);
          stack.push([target, 0]);
        }
      }
    }
  }
  {
    /** @type {Map<string, number>} */
    const pending = new Map(nodes.map((n) => [n.id, 0]));
    for (const targets of dagOut.values()) for (const t of targets) pending.set(t, (pending.get(t) ?? 0) + 1);
    const queue = nodes.filter((n) => pending.get(n.id) === 0).map((n) => n.id);
    for (const id of queue) layerMap.set(id, 0);
    for (let i = 0; i < queue.length; i++) {
      const nid = queue[i];
      const next = (layerMap.get(nid) ?? 0) + 1;
      for (const target of dagOut.get(nid) ?? []) {
        if (next > (layerMap.get(target) ?? 0)) layerMap.set(target, next);
        const left = (pending.get(target) ?? 0) - 1;
        pending.set(target, left);
        if (left === 0) queue.push(target);
      }
    }
  }
  for (const n of nodes) if (!layerMap.has(n.id)) layerMap.set(n.id, 0);

  // Step 2: layer arrays.
  const maxLayer = Math.max(...layerMap.values(), 0);
  /** @type {string[][]} */
  const layerArrays = Array.from({ length: maxLayer + 1 }, () => []);
  for (const n of nodes) layerArrays[layerMap.get(n.id) ?? 0].push(n.id);

  // Step 3: barycenter ordering (3 down/up sweeps to reduce crossings).
  for (let pass = 0; pass < 3; pass++) {
    for (let layer = 1; layer <= maxLayer; layer++) {
      const arr = layerArrays[layer];
      const prevArr = layerArrays[layer - 1];
      /** @type {Map<string, number>} */
      const bc = new Map();
      for (const nid of arr) {
        const left = (inMap.get(nid) ?? []).filter((n) => layerMap.get(n) === layer - 1);
        bc.set(nid, left.length > 0 ? left.reduce((s, n) => s + prevArr.indexOf(n), 0) / left.length : arr.indexOf(nid));
      }
      arr.sort((a, b) => (bc.get(a) ?? 0) - (bc.get(b) ?? 0));
    }
    for (let layer = maxLayer - 1; layer >= 0; layer--) {
      const arr = layerArrays[layer];
      const nextArr = layerArrays[layer + 1] ?? [];
      /** @type {Map<string, number>} */
      const bc = new Map();
      for (const nid of arr) {
        const right = (outMap.get(nid) ?? []).filter((n) => layerMap.get(n) === layer + 1);
        bc.set(nid, right.length > 0 ? right.reduce((s, n) => s + nextArr.indexOf(n), 0) / right.length : arr.indexOf(nid));
      }
      arr.sort((a, b) => (bc.get(a) ?? 0) - (bc.get(b) ?? 0));
    }
  }

  // Step 3b: global group order; cluster same-group nodes within each layer.
  /** @type {Map<string, { sum: number, count: number }>} */
  const groupAvg = new Map();
  for (const arr of layerArrays) {
    arr.forEach((nid, i) => {
      const gid = n2g.get(nid);
      if (!gid) return;
      const entry = groupAvg.get(gid) ?? { sum: 0, count: 0 };
      entry.sum += i;
      entry.count++;
      groupAvg.set(gid, entry);
    });
  }
  /** @type {Map<string, number>} */
  const groupRank = new Map();
  [...groupAvg.entries()]
    .sort((a, b) => a[1].sum / a[1].count - b[1].sum / b[1].count)
    .forEach(([gid], i) => groupRank.set(gid, i));
  const rankOf = (/** @type {string} */ id) => (n2g.has(id) ? (groupRank.get(/** @type {string} */ (n2g.get(id))) ?? 999) : -1);

  for (const arr of layerArrays) {
    /** @type {Map<string, number>} */
    const order = new Map();
    arr.forEach((nid, i) => order.set(nid, i));
    arr.sort((a, b) => rankOf(a) - rankOf(b) || (order.get(a) ?? 0) - (order.get(b) ?? 0));
  }

  // Step 3c: semantic vertical ordering (application, data/storage, security, operations).
  /** @type {Map<string, number>} */
  const semanticOrder = new Map();
  for (const n of nodes) {
    const order = nodeLayerOrder(n, registry);
    if (order !== undefined) semanticOrder.set(n.id, order);
  }
  if (semanticOrder.size > 0) {
    for (const arr of layerArrays) {
      /** @type {Map<string, number>} */
      const order = new Map();
      arr.forEach((nid, i) => order.set(nid, i));
      arr.sort(
        (a, b) =>
          (semanticOrder.get(a) ?? 999) - (semanticOrder.get(b) ?? 999) ||
          rankOf(a) - rankOf(b) ||
          (order.get(a) ?? 0) - (order.get(b) ?? 0),
      );
    }
  }

  // Step 4: coordinates with group-aware spacing.
  /** @type {Map<string, Point>} */
  const absPos = new Map();
  /** @param {string[]} ids */
  const stackHeight = (ids) => {
    if (ids.length === 0) return 0;
    let h = NODE_FOOTPRINT_H;
    for (let i = 1; i < ids.length; i++) {
      h += (gidOf(ids[i - 1]) !== gidOf(ids[i]) ? V_GAP + GROUP_SEP : V_GAP) + NODE_FOOTPRINT_H;
    }
    return h;
  };

  // Step 4a: wrap genuinely chain-like diagrams (>= 12 layers, >= 80% single-node layers).
  const totalCols = maxLayer + 1;
  const singleNodeLayers = layerArrays.filter((arr) => arr.length <= 1).length;
  const shouldWrap = totalCols >= 12 && singleNodeLayers / totalCols >= 0.8;
  /** @type {number[]} */
  const layerColumn = [];
  /** @type {number[]} */
  const layerRow = [];
  const colsPerRow = shouldWrap ? Math.max(3, Math.ceil(Math.sqrt(totalCols * 1.5))) : totalCols;
  for (let l = 0; l <= maxLayer; l++) {
    layerColumn.push(shouldWrap ? l % colsPerRow : l);
    layerRow.push(shouldWrap ? Math.floor(l / colsPerRow) : 0);
  }

  const semanticRows =
    semanticOrder.size > 0 ? [...new Set(nodes.map((n) => semanticOrder.get(n.id) ?? 0))].sort((a, b) => a - b) : [0];
  const semanticRowFor = (/** @type {string} */ id) => semanticOrder.get(id) ?? semanticRows[0] ?? 0;
  const rowGap = semanticOrder.size > 0 ? SEMANTIC_ROW_GAP : 0;
  const visualRows = Math.max(...layerRow, 0) + 1;
  /** @type {Array<Map<number, number>>} */
  const rowSemanticOffsets = Array.from({ length: visualRows }, () => new Map());
  /** @type {number[]} */
  const rowMaxH = [];
  for (let row = 0; row < visualRows; row++) {
    let offset = 0;
    for (const semanticRow of semanticRows) {
      let band = 0;
      for (let layer = 0; layer <= maxLayer; layer++) {
        if (layerRow[layer] !== row) continue;
        band = Math.max(band, stackHeight(layerArrays[layer].filter((id) => semanticRowFor(id) === semanticRow)));
      }
      if (band === 0) continue;
      rowSemanticOffsets[row].set(semanticRow, offset);
      offset += band + rowGap;
    }
    rowMaxH[row] = Math.max(offset - rowGap, NODE_FOOTPRINT_H);
  }
  /** @type {number[]} */
  const rowYOffsets = [];
  let acc = 0;
  for (let r = 0; r < rowMaxH.length; r++) {
    rowYOffsets[r] = acc;
    acc += rowMaxH[r] + WRAP_ROW_GAP;
  }

  // Top-align each semantic band so short layers don't inflate group boxes.
  for (let layer = 0; layer <= maxLayer; layer++) {
    const row = layerRow[layer];
    const x = ORIGIN + layerColumn[layer] * LAYER_GAP;
    for (const semanticRow of semanticRows) {
      const ids = layerArrays[layer].filter((id) => semanticRowFor(id) === semanticRow);
      let y = ORIGIN + rowYOffsets[row] + (rowSemanticOffsets[row].get(semanticRow) ?? 0);
      ids.forEach((id, i) => {
        if (i > 0) y += gidOf(ids[i - 1]) !== gidOf(id) ? V_GAP + GROUP_SEP : V_GAP;
        absPos.set(id, { x, y });
        y += NODE_FOOTPRINT_H;
      });
    }
  }

  // Preserved positions (previous layout or user edits) win; new nodes move clear of them.
  /** @type {Set<string>} */
  const fixedNodeIds = new Set();
  const hinted = diagram.layout?.nodes ?? {};
  for (const n of nodes) {
    const pos = hinted[n.id];
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) continue;
    absPos.set(n.id, { x: pos.x, y: pos.y });
    fixedNodeIds.add(n.id);
  }
  if (fixedNodeIds.size > 0) {
    /** @type {Point[]} */
    const placed = nodes.filter((n) => fixedNodeIds.has(n.id)).map((n) => /** @type {Point} */ (absPos.get(n.id)));
    for (const n of nodes) {
      if (fixedNodeIds.has(n.id)) continue;
      const pos = absPos.get(n.id);
      if (!pos) continue;
      while (placed.some((existing) => overlaps(pos, existing))) pos.y += NODE_FOOTPRINT_H + V_GAP;
      placed.push(pos);
    }
  }

  // Keep every icon clear of the label footprint of the node above it. Preserved (user or
  // previous) positions move only when an icon actually overlaps a label (stale coordinates);
  // tighter but valid spacing is kept. Newly placed nodes get the full spacing.
  {
    const byY = (/** @type {Point} */ a, /** @type {Point} */ b) => a.y - b.y || a.x - b.x;
    const pointsOf = (/** @type {boolean} */ fixed) =>
      nodes
        .filter((n) => fixedNodeIds.has(n.id) === fixed)
        .map((n) => absPos.get(n.id))
        .filter((p) => p != null)
        .sort(byY);
    const spacing = NODE_FOOTPRINT_H + V_GAP;
    /** @type {Point[]} */
    const placed = [];
    for (const pos of pointsOf(true)) {
      for (const existing of placed) {
        if (horizontallyOverlaps(pos, existing) && Math.abs(pos.y - existing.y) < NODE_FOOTPRINT_H) pos.y = existing.y + spacing;
      }
      placed.push(pos);
    }
    for (const pos of pointsOf(false)) {
      for (let guard = 0; guard <= placed.length; guard++) {
        const blocker = placed.find((p) => horizontallyOverlaps(pos, p) && pos.y < p.y + spacing && pos.y + spacing > p.y);
        if (!blocker) break;
        pos.y = blocker.y + spacing;
      }
      placed.push(pos);
    }
  }

  // Step 5: group bounding boxes, then push overlapping groups apart.
  /** @type {Map<string, Rect>} */
  const gBounds = new Map();
  const recomputeGroupBounds = () => {
    for (const g of groups) {
      const pts = g.children.map((id) => absPos.get(id)).filter((p) => p != null);
      if (pts.length > 0) gBounds.set(g.id, boundsForNodePositions(pts));
    }
  };
  recomputeGroupBounds();

  /** @param {string} id @param {Point} pos */
  const collidesWithOtherNode = (id, pos) => nodes.some((n) => n.id !== id && absPos.has(n.id) && overlaps(pos, /** @type {Point} */ (absPos.get(n.id))));
  /** @param {Point} pos @param {Rect} gb */
  const insideBox = (pos, gb) => pos.x + NODE_W > gb.x && pos.x < gb.x + gb.w && pos.y + NODE_FOOTPRINT_H > gb.y && pos.y < gb.y + gb.h;

  // Step 5a: ungrouped nodes at or above a group's first row (callers, edge services) stay on top;
  // move the group below them instead of pushing them under the group.
  for (const g of [...groups].sort((a, b) => (gBounds.get(a.id)?.y ?? 0) - (gBounds.get(b.id)?.y ?? 0))) {
    const gb = gBounds.get(g.id);
    if (!gb) continue;
    const topMemberY = Math.min(...g.children.map((id) => absPos.get(id)?.y ?? Infinity));
    let required = gb.y;
    for (const n of nodes) {
      const pos = absPos.get(n.id);
      if (!pos || n2g.has(n.id) || !insideBox(pos, gb) || pos.y > topMemberY) continue;
      required = Math.max(required, pos.y + NODE_FOOTPRINT_H + GROUP_SEP);
    }
    const delta = required - gb.y;
    if (delta <= 0) continue;
    for (const cid of g.children) {
      const p = absPos.get(cid);
      if (p) p.y += delta;
    }
    recomputeGroupBounds();
  }

  // Step 5b: push overlapping groups apart (lower group moves down).
  for (let pass = 0; pass < 15; pass++) {
    let changed = false;
    const gIds = [...gBounds.keys()].sort((a, b) => (gBounds.get(a)?.y ?? 0) - (gBounds.get(b)?.y ?? 0));
    for (let i = 0; i < gIds.length; i++) {
      const gA = gBounds.get(gIds[i]);
      if (!gA) continue;
      for (let j = i + 1; j < gIds.length; j++) {
        const gB = gBounds.get(gIds[j]);
        if (!gB) continue;
        const hOverlap = gA.x < gB.x + gB.w && gA.x + gA.w > gB.x;
        if (!hOverlap) continue;
        const pushY = gA.y + gA.h + GROUP_SEP - gB.y;
        if (pushY <= 0) continue;
        changed = true;
        const group = groups.find((g) => g.id === gIds[j]);
        for (const cid of group?.children ?? []) {
          const p = absPos.get(cid);
          if (p) p.y += pushY;
        }
        gB.y += pushY;
      }
    }
    if (!changed) break;
  }

  // Step 5c: push remaining ungrouped nodes below group boxes, clear of every other node.
  /** @type {Map<string, { originalY: number, firstPushY: number }>} */
  const pushed = new Map();
  for (const n of nodes) {
    if (n2g.has(n.id)) continue;
    const pos = absPos.get(n.id);
    if (!pos) continue;
    const originalY = pos.y;
    let firstPushY = Infinity;
    let moved = true;
    for (let guard = 0; moved && guard < 50; guard++) {
      moved = false;
      for (const gb of gBounds.values()) {
        if (insideBox(pos, gb)) {
          pos.y = gb.y + gb.h + GROUP_SEP;
          firstPushY = Math.min(firstPushY, pos.y);
          moved = true;
        }
      }
      if (!moved && collidesWithOtherNode(n.id, pos)) {
        pos.y += NODE_FOOTPRINT_H + V_GAP;
        moved = true;
      }
    }
    if (pos.y !== originalY) pushed.set(n.id, { originalY, firstPushY: Number.isFinite(firstPushY) ? firstPushY : pos.y });
  }

  // Step 5d: pushing can invert the semantic order within a column (e.g. security below
  // monitoring). Re-stack the ungrouped nodes at or below the first pushed node in each column.
  if (pushed.size > 0) {
    /** @type {Map<number, string[]>} */
    const columns = new Map();
    for (const id of pushed.keys()) {
      const x = /** @type {Point} */ (absPos.get(id)).x;
      columns.set(x, [...(columns.get(x) ?? []), id]);
    }
    for (const [x, ids] of columns) {
      const startY = Math.min(...ids.map((id) => /** @type {{ firstPushY: number }} */ (pushed.get(id)).firstPushY));
      const stack = nodes
        .filter((n) => !n2g.has(n.id) && absPos.get(n.id)?.x === x && /** @type {Point} */ (absPos.get(n.id)).y >= startY - GROUP_SEP && !fixedNodeIds.has(n.id))
        .map((n) => n.id)
        .sort(
          (a, b) =>
            (semanticOrder.get(a) ?? 999) - (semanticOrder.get(b) ?? 999) ||
            (pushed.get(a)?.originalY ?? /** @type {Point} */ (absPos.get(a)).y) - (pushed.get(b)?.originalY ?? /** @type {Point} */ (absPos.get(b)).y),
        );
      if (stack.length < 2) continue;
      const inStack = new Set(stack);
      let y = startY;
      for (const id of stack) {
        const pos = /** @type {Point} */ (absPos.get(id));
        pos.y = y;
        for (let guard = 0; guard < 50; guard++) {
          const blocked =
            [...gBounds.values()].some((gb) => insideBox(pos, gb)) ||
            nodes.some((n) => !inStack.has(n.id) && absPos.has(n.id) && overlaps(pos, /** @type {Point} */ (absPos.get(n.id))));
          if (!blocked) break;
          pos.y += NODE_FOOTPRINT_H + V_GAP;
        }
        inStack.delete(id);
        y = pos.y + NODE_FOOTPRINT_H + V_GAP;
      }
    }
  }
  recomputeGroupBounds();

  // Sparse non-network groups split into compact visual segments.
  /** @type {GroupCluster[]} */
  const groupClusters = [];
  /** @type {Record<string, string>} */
  const nodeClusterKeys = {};
  for (const g of groups) {
    const splitSparseRuns = !isNetworkGroup(g);
    const children = g.children
      .filter((id) => absPos.has(id))
      .sort((a, b) => (layerMap.get(a) ?? 0) - (layerMap.get(b) ?? 0) || (absPos.get(a)?.y ?? 0) - (absPos.get(b)?.y ?? 0));
    if (children.length === 0) continue;
    /** @type {string[][]} */
    const runs = [];
    /** @type {string[]} */
    let current = [];
    /** @type {number | null} */
    let previousLayer = null;
    for (const childId of children) {
      const layer = layerMap.get(childId) ?? 0;
      if (splitSparseRuns && previousLayer != null && layer - previousLayer > GROUP_SPLIT_LAYER_GAP && current.length > 0) {
        runs.push(current);
        current = [];
      }
      current.push(childId);
      previousLayer = layer;
    }
    if (current.length > 0) runs.push(current);
    runs.forEach((run, i) => {
      const pts = run.map((id) => absPos.get(id)).filter((p) => p != null);
      if (pts.length === 0) return;
      const key = `${g.id}__${i}`;
      const bounds = boundsForNodePositions(pts);
      /** @type {GroupCluster} */
      const cluster = { key, groupId: g.id, label: g.label, children: run, ...bounds };
      if (g.type) cluster.type = g.type;
      groupClusters.push(cluster);
      for (const childId of run) nodeClusterKeys[childId] = key;
    });
  }
  const clusterByKey = new Map(groupClusters.map((c) => [c.key, c]));

  /** @type {Record<string, Point>} */
  const absPositions = {};
  /** @type {Record<string, Point>} */
  const relPositions = {};
  /** @type {Record<string, number>} */
  const layers = {};
  /** @type {Record<string, Rect>} */
  const groupBounds = {};
  for (const [k, v] of gBounds) groupBounds[k] = v;
  for (const n of nodes) {
    const abs = absPos.get(n.id);
    if (!abs) continue;
    absPositions[n.id] = abs;
    layers[n.id] = layerMap.get(n.id) ?? 0;
    const cluster = clusterByKey.get(nodeClusterKeys[n.id] ?? "");
    relPositions[n.id] = cluster ? { x: abs.x - cluster.x, y: abs.y - cluster.y } : { x: abs.x, y: abs.y };
  }
  return { absPositions, relPositions, groupBounds, groupClusters, nodeClusterKeys, layers, layerArrays };
}

/**
 * Return a copy of the diagram whose `layout.nodes` holds a position for every node. Positions of
 * nodes that also exist in `previous` are preserved so refinements don't reshuffle the diagram.
 * @param {Diagram} diagram
 * @param {Diagram | null} [previous]
 * @param {LayoutRegistry} [registry]
 * @returns {Diagram}
 */
export function withLayoutMetadata(diagram, previous = null, registry = {}) {
  const previousNodes = previous?.layout?.nodes ?? {};
  const ids = new Set(diagram.nodes.map((n) => n.id));
  /** @type {Record<string, Point>} */
  const preserved = {};
  for (const [id, pos] of Object.entries(previousNodes)) if (ids.has(id)) preserved[id] = { x: pos.x, y: pos.y };
  /** @type {Diagram} */
  const candidate = {
    ...diagram,
    nodes: diagram.nodes.map((n) => ({ ...n })),
    connections: diagram.connections.map((c) => ({ ...c })),
    layout: { nodes: preserved },
  };
  if (diagram.groups) candidate.groups = diagram.groups.map((g) => ({ ...g, children: [...g.children] }));
  const layout = computeLayout(candidate, registry);
  return { ...candidate, layout: { nodes: layout.absPositions } };
}
