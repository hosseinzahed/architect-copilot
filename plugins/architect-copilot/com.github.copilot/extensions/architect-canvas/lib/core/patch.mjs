// @ts-check
// Patch refinement for structural diagrams.
// Ported from archiverge (MIT, https://github.com/hosseinzahed/archiverge)
// src/main/tools/diagramTool.ts: applyDiagramPatch / summarizePatchOperations.
// Returns { ok: true, data } | { ok: false, error } instead of JSON strings.
import { checkIntegrity, cleanConnection, cleanGroup, cleanNode, structuralSnapshot } from "./model.mjs";
import { clone, deepEqual, isObject } from "./util.mjs";

/**
 * @typedef {import("./model.mjs").Diagram} Diagram
 * @typedef {import("./model.mjs").DiagramNode} DiagramNode
 * @typedef {{ ok: true, data: Diagram } | { ok: false, error: string }} PatchResult
 */

const NODE_FIELDS = ["label", "provider", "service", "iconId", "iconUrl", "tier", "properties"];
const GROUP_FIELDS = ["label", "children", "type"];

/** @param {{ from: string, to: string, label?: string }} edge */
function edgeKey(edge) {
  return JSON.stringify([String(edge.from ?? ""), String(edge.to ?? ""), String(edge.label ?? "")]);
}

/**
 * Patch payload: the nested object (`node`, `connection`, `group`) or the operation's own fields.
 * @param {Record<string, any>} rawOp
 * @param {string} nestedKey
 * @returns {Record<string, any>}
 */
function operationPayload(rawOp, nestedKey) {
  const nested = rawOp[nestedKey];
  if (isObject(nested)) return nested;
  /** @type {Record<string, any>} */
  const out = {};
  for (const [key, value] of Object.entries(rawOp)) if (key !== "op" && key !== "index" && key !== nestedKey) out[key] = value;
  return out;
}

/**
 * @param {Record<string, any>} rawOp
 * @param {string} nestedKey
 */
function operationTargetId(rawOp, nestedKey) {
  if (typeof rawOp.id === "string" && rawOp.id) return rawOp.id;
  const payload = rawOp[nestedKey];
  if (isObject(payload) && typeof payload.id === "string" && payload.id) return payload.id;
  return null;
}

/**
 * Apply patch operations. Rejects stale versions, invalid references and no-op patches.
 * @param {Diagram | null | undefined} current
 * @param {unknown[]} operations
 * @param {{ currentVersion?: number | null, baseVersion?: number | null }} [options]
 * @returns {PatchResult}
 */
export function applyDiagramPatch(current, operations, options = {}) {
  const { currentVersion = null, baseVersion = null } = options;
  if (!current) return { ok: false, error: "No current diagram is available for refinement. Render a diagram first." };
  if (baseVersion != null && currentVersion != null && Math.trunc(baseVersion) !== Math.trunc(currentVersion)) {
    return {
      ok: false,
      error: `Stale diagram patch: base version ${baseVersion} does not match current version ${currentVersion}. Call architect_get_state and patch the latest version.`,
    };
  }
  if (!Array.isArray(operations) || operations.length === 0) return { ok: false, error: "At least one patch operation is required" };

  /** @type {Diagram} */
  const data = clone(current);
  data.nodes ??= [];
  data.connections ??= [];
  data.groups ??= [];

  for (const rawOp of operations) {
    if (!isObject(rawOp)) return { ok: false, error: "Patch operations must be objects" };
    const op = rawOp.op;
    const nodesById = new Map(data.nodes.map((n) => [n.id, n]));
    const groups = /** @type {import("./model.mjs").DiagramGroup[]} */ (data.groups);
    const groupsById = new Map(groups.map((g) => [g.id, g]));

    if (op === "add_node") {
      const node = cleanNode(operationPayload(rawOp, "node"));
      if (!node) return { ok: false, error: "add_node requires a node with id and label" };
      if (nodesById.has(node.id)) return { ok: false, error: `Node already exists: ${node.id}` };
      data.nodes.push(node);
    } else if (op === "remove_node") {
      const nodeId = operationTargetId(rawOp, "node");
      if (!nodeId) return { ok: false, error: "remove_node requires id" };
      if (!nodesById.has(nodeId)) return { ok: false, error: `Node not found: ${nodeId}` };
      data.nodes = data.nodes.filter((n) => n.id !== nodeId);
      data.connections = data.connections.filter((e) => e.from !== nodeId && e.to !== nodeId);
      for (const group of groups) group.children = group.children.filter((c) => c !== nodeId);
      data.groups = groups.filter((g) => g.children.length > 0);
      if (data.layout?.nodes) delete data.layout.nodes[nodeId];
    } else if (op === "update_node") {
      const nodeId = operationTargetId(rawOp, "node");
      const target = nodeId ? nodesById.get(nodeId) : undefined;
      if (!target) return { ok: false, error: `Node not found: ${nodeId}` };
      const updates = operationPayload(rawOp, "node");
      /** @type {Record<string, any>} */
      const merged = { ...target };
      for (const key of NODE_FIELDS) {
        if (!(key in updates)) continue;
        if (updates[key] === null || updates[key] === "") delete merged[key];
        else merged[key] = updates[key];
      }
      const cleaned = cleanNode(merged);
      if (!cleaned) return { ok: false, error: `update_node would leave node ${nodeId} without a label` };
      data.nodes[data.nodes.indexOf(target)] = cleaned;
    } else if (op === "add_connection") {
      const connection = cleanConnection(operationPayload(rawOp, "connection"));
      if (!connection) return { ok: false, error: "add_connection requires from and to" };
      if (data.connections.some((e) => edgeKey(e) === edgeKey(connection))) continue;
      data.connections.push(connection);
    } else if (op === "remove_connection") {
      const index = rawOp.index;
      const target = cleanConnection(operationPayload(rawOp, "connection"));
      if (Number.isInteger(index) && index >= 0 && index < data.connections.length) {
        data.connections.splice(index, 1);
      } else if (target) {
        const before = data.connections.length;
        const unlabeled = target.label === undefined;
        data.connections = data.connections.filter((e) =>
          unlabeled ? !(e.from === target.from && e.to === target.to) : edgeKey(e) !== edgeKey(target),
        );
        if (data.connections.length === before) return { ok: false, error: `Connection not found: ${target.from} -> ${target.to}` };
      } else {
        return { ok: false, error: "remove_connection requires an index or a connection" };
      }
    } else if (op === "update_connection") {
      const index = rawOp.index;
      const connection = cleanConnection(operationPayload(rawOp, "connection"));
      if (!Number.isInteger(index) || index < 0 || index >= data.connections.length || !connection) {
        return { ok: false, error: "update_connection requires a valid index and a connection with from and to" };
      }
      data.connections[index] = connection;
    } else if (op === "add_group") {
      const group = cleanGroup(operationPayload(rawOp, "group"));
      if (!group) return { ok: false, error: "add_group requires a group with id, label and children" };
      if (groupsById.has(group.id)) return { ok: false, error: `Group already exists: ${group.id}` };
      groups.push(group);
    } else if (op === "remove_group") {
      const groupId = operationTargetId(rawOp, "group");
      if (!groupId) return { ok: false, error: "remove_group requires id" };
      if (!groupsById.has(groupId)) return { ok: false, error: `Group not found: ${groupId}` };
      data.groups = groups.filter((g) => g.id !== groupId);
    } else if (op === "update_group") {
      const groupId = operationTargetId(rawOp, "group");
      const target = groupId ? groupsById.get(groupId) : undefined;
      if (!target) return { ok: false, error: `Group not found: ${groupId}` };
      const updates = operationPayload(rawOp, "group");
      /** @type {Record<string, any>} */
      const merged = { ...target };
      for (const key of GROUP_FIELDS) if (key in updates) merged[key] = updates[key];
      const cleaned = cleanGroup(merged);
      if (!cleaned) return { ok: false, error: `update_group produced an invalid group ${groupId}` };
      groups[groups.indexOf(target)] = cleaned;
    } else {
      return { ok: false, error: `Unsupported patch operation: ${String(op)}` };
    }
  }

  if (data.groups && data.groups.length === 0) delete data.groups;
  const integrityError = checkIntegrity(data);
  if (integrityError) return { ok: false, error: integrityError };
  if (deepEqual(structuralSnapshot(data), structuralSnapshot({ ...current, groups: current.groups ?? [] }))) {
    return { ok: false, error: "Patch did not change the diagram" };
  }
  return { ok: true, data };
}

/**
 * @param {Diagram | null | undefined} data
 * @param {string} nodeId
 */
function nodeById(data, nodeId) {
  return data?.nodes?.find((n) => n.id === nodeId) ?? null;
}

/**
 * @param {Diagram | null | undefined} data
 * @param {string} nodeId
 */
function nodeLabel(data, nodeId) {
  return nodeById(data, nodeId)?.label?.trim() || nodeId;
}

/**
 * @param {Record<string, any>} rawOp
 * @param {string} nestedKey
 */
function payloadLabel(rawOp, nestedKey) {
  const payload = operationPayload(rawOp, nestedKey);
  for (const key of ["label", "id"]) {
    const value = payload[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return operationTargetId(rawOp, nestedKey) || "item";
}

/**
 * @param {Record<string, any>} rawOp
 * @param {Diagram | null} currentData
 * @param {Diagram | null} updatedData
 * @param {number} [index]
 */
function connectionLabel(rawOp, currentData, updatedData, index) {
  let connection = operationPayload(rawOp, "connection");
  if (!(connection.from || connection.from_node) && Number.isInteger(index)) {
    connection = currentData?.connections?.[/** @type {number} */ (index)] ?? connection;
  }
  const src = String(connection.from || connection.from_node || "").trim();
  const dst = String(connection.to || "").trim();
  if (!src || !dst) return "connection";
  const label = (/** @type {string} */ id) => {
    const after = nodeLabel(updatedData, id);
    return after === id ? nodeLabel(currentData, id) : after;
  };
  return `${label(src)} -> ${label(dst)}`;
}

/** @param {unknown} value */
function displayValue(value) {
  return value == null || value === "" ? "(empty)" : typeof value === "object" ? JSON.stringify(value) : String(value);
}

/**
 * Short user-facing summary of a patch: "+ Redis", "- WAF", "SQL -> Cosmos DB", ...
 * @param {unknown[]} operations
 * @param {{ currentData?: Diagram | null, updatedData?: Diagram | null, maxLines?: number }} [options]
 */
export function summarizePatchOperations(operations, options = {}) {
  const { currentData = null, updatedData = null, maxLines = 6 } = options;
  /** @type {string[]} */
  const lines = [];
  for (const rawOp of operations) {
    if (!isObject(rawOp)) continue;
    const op = rawOp.op;
    if (op === "add_node") lines.push(`+ ${payloadLabel(rawOp, "node")}`);
    else if (op === "remove_node") lines.push(`- ${nodeLabel(currentData, operationTargetId(rawOp, "node") || payloadLabel(rawOp, "node"))}`);
    else if (op === "update_node") {
      const nodeId = operationTargetId(rawOp, "node") || payloadLabel(rawOp, "node");
      const before = nodeLabel(currentData, nodeId);
      const after = nodeLabel(updatedData, nodeId);
      if (before !== after) {
        lines.push(`${before} -> ${after}`);
      } else {
        /** @type {Record<string, any>} */
        const beforeNode = nodeById(currentData, nodeId) ?? {};
        /** @type {Record<string, any>} */
        const afterNode = nodeById(updatedData, nodeId) ?? {};
        const changed = ["service", "iconId", "tier", "provider", "properties"].find((k) => !deepEqual(beforeNode[k], afterNode[k]));
        if (changed === "service") lines.push(`${after}: ${displayValue(beforeNode.service)} -> ${displayValue(afterNode.service)}`);
        else if (changed) lines.push(`${after}: ${changed}=${displayValue(beforeNode[changed])} -> ${displayValue(afterNode[changed])}`);
      }
    } else if (op === "add_connection") lines.push(`+ ${connectionLabel(rawOp, currentData, updatedData)}`);
    else if (op === "remove_connection") lines.push(`- ${connectionLabel(rawOp, currentData, updatedData, rawOp.index)}`);
    else if (op === "update_connection") lines.push(`~ ${connectionLabel(rawOp, currentData, updatedData, rawOp.index)}`);
    else if (op === "add_group") lines.push(`+ Group: ${payloadLabel(rawOp, "group")}`);
    else if (op === "remove_group") lines.push(`- Group: ${payloadLabel(rawOp, "group")}`);
    else if (op === "update_group") lines.push(`~ Group: ${payloadLabel(rawOp, "group")}`);
  }
  if (lines.length <= maxLines) return lines;
  const extra = lines.length - maxLines;
  return [...lines.slice(0, maxLines), `+ ${extra} more adjustment${extra === 1 ? "" : "s"}`];
}
