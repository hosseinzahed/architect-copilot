// @ts-check
// Structural architecture model: types, tiers, JSON schemas, normalization and integrity checks.
// Provider-agnostic: provider packs only contribute vocabularies through the registry.
import { isObject, str } from "./util.mjs";

/**
 * @typedef {Object} DiagramNode
 * @property {string} id
 * @property {string} label
 * @property {string} [provider]   Provider pack id (e.g. "azure", "generic").
 * @property {string} [service]    Canonical service name.
 * @property {string} [iconId]     Icon id within the provider pack.
 * @property {string} [iconUrl]    Allow-listed draw.io library image URL (long-tail icons).
 * @property {string} [tier]       One of TIERS.
 * @property {Record<string, string>} [properties] Optional facts such as name, sku, region.
 */

/**
 * @typedef {Object} DiagramConnection
 * @property {string} from
 * @property {string} to
 * @property {string} [label]
 */

/**
 * @typedef {Object} DiagramGroup
 * @property {string} id
 * @property {string} label
 * @property {string} [type]
 * @property {string[]} children
 */

/**
 * @typedef {Object} DiagramLayout
 * @property {Record<string, {x: number, y: number}>} nodes
 */

/**
 * @typedef {Object} Diagram
 * @property {string} title
 * @property {DiagramNode[]} nodes
 * @property {DiagramConnection[]} connections
 * @property {DiagramGroup[]} [groups]
 * @property {DiagramLayout} [layout]
 */

/** Ordered tiers. The order defines the vertical semantic bands of the layout. */
export const TIERS = /** @type {const} */ ([
  "client",
  "edge",
  "compute",
  "integration",
  "ai",
  "data",
  "storage",
  "security",
  "monitoring",
  "observability",
  "devops",
  "support",
]);

export const VALID_TIERS = new Set(/** @type {readonly string[]} */ (TIERS));

/** Tier (or service category) → semantic row: application, data, security, operations. */
export const LAYER_ORDER = /** @type {Record<string, number>} */ ({
  client: 0,
  edge: 0,
  app: 0,
  application: 0,
  compute: 0,
  integration: 0,
  ai: 0,
  web: 0,
  networking: 0,
  messaging: 0,
  data: 1,
  storage: 1,
  database: 1,
  analytics: 1,
  security: 2,
  identity: 2,
  monitoring: 3,
  observability: 3,
  devops: 3,
  support: 3,
  supportive: 3,
  operations: 3,
  management: 3,
});

const MAX_PROPERTY_KEYS = 12;
const MAX_PROPERTY_LENGTH = 200;

const NODE_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string", description: "Unique node id (stable across refinements)." },
    label: { type: "string", description: "Short display label, at most 4 words." },
    provider: {
      type: "string",
      description:
        "Provider pack id that owns the icon, for example 'azure' or 'generic'. Call architect_list_providers for the available packs. Omit for plain components.",
    },
    service: { type: "string", description: "Canonical service or product name, for example 'Azure App Service'." },
    iconId: { type: "string", description: "Icon id from the provider pack catalog (exact kebab-case)." },
    iconUrl: {
      type: "string",
      description: "Only for icons missing from the pack catalog: an https://app.diagrams.net/img/lib/... URL returned by the draw.io MCP search_shapes tool.",
    },
    tier: { type: "string", enum: [...TIERS], description: "Architectural tier; controls the vertical band." },
    properties: {
      type: "object",
      description: "Optional facts such as name, sku, region, zones. String values only.",
      additionalProperties: { type: "string" },
    },
  },
  required: ["id", "label", "tier"],
};

const CONNECTION_SCHEMA = {
  type: "object",
  properties: {
    from: { type: "string", description: "Source node id (request or data origin)." },
    to: { type: "string", description: "Target node id." },
    label: { type: "string", description: "Optional short label, at most 3 words (e.g. HTTPS, Events)." },
  },
  required: ["from", "to"],
};

const GROUP_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    label: { type: "string" },
    type: {
      type: "string",
      description: "Group type from the generic or provider pack vocabulary (e.g. zone, network, region, vnet, subnet, subscription, resource-group).",
    },
    children: { type: "array", items: { type: "string" }, description: "Node ids; a node belongs to at most one group." },
  },
  required: ["id", "label", "children"],
};

export const DIAGRAM_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string", description: "Diagram title." },
    nodes: { type: "array", items: NODE_SCHEMA, description: "Nodes ordered left-to-right along the main data flow." },
    connections: { type: "array", items: CONNECTION_SCHEMA },
    groups: { type: "array", items: GROUP_SCHEMA },
  },
  required: ["title", "nodes", "connections"],
};

export const PATCH_OPERATIONS = /** @type {const} */ ([
  "add_node",
  "remove_node",
  "update_node",
  "add_connection",
  "remove_connection",
  "update_connection",
  "add_group",
  "remove_group",
  "update_group",
]);

export const PATCH_OPERATIONS_SCHEMA = {
  type: "array",
  description: "Small set of edits. Do not repeat unchanged items.",
  minItems: 1,
  items: {
    type: "object",
    properties: {
      op: { type: "string", enum: [...PATCH_OPERATIONS] },
      id: { type: "string", description: "Target node or group id for update/remove operations." },
      index: { type: "integer", description: "Target connection index for update/remove_connection." },
      node: { type: "object", description: "Node payload (same fields as diagram nodes)." },
      connection: { type: "object", description: "Connection payload: from, to, label." },
      group: { type: "object", description: "Group payload: id, label, type, children." },
    },
    required: ["op"],
  },
};

/**
 * @param {unknown} raw
 * @returns {Record<string, string> | undefined}
 */
function cleanProperties(raw) {
  if (!isObject(raw)) return undefined;
  /** @type {Record<string, string>} */
  const out = {};
  for (const [key, value] of Object.entries(raw).slice(0, MAX_PROPERTY_KEYS)) {
    const k = str(key);
    if (!k || value == null || typeof value === "object") continue;
    const v = String(value).trim().slice(0, MAX_PROPERTY_LENGTH);
    if (v) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * @param {unknown} raw
 * @returns {DiagramNode | null}
 */
export function cleanNode(raw) {
  if (!isObject(raw)) return null;
  const id = str(raw.id);
  const label = str(raw.label);
  if (!id || !label) return null;
  /** @type {DiagramNode} */
  const node = { id, label };
  const provider = str(raw.provider).toLowerCase();
  if (provider) node.provider = provider;
  if (str(raw.service)) node.service = str(raw.service);
  if (str(raw.iconId)) node.iconId = str(raw.iconId);
  if (str(raw.iconUrl)) node.iconUrl = str(raw.iconUrl);
  const tier = str(raw.tier).toLowerCase();
  if (tier) node.tier = tier;
  const properties = cleanProperties(raw.properties);
  if (properties) node.properties = properties;
  return node;
}

/**
 * @param {unknown} raw
 * @returns {DiagramConnection | null}
 */
export function cleanConnection(raw) {
  if (!isObject(raw)) return null;
  const from = str(raw.from || raw.from_node || raw.source);
  const to = str(raw.to || raw.target);
  if (!from || !to) return null;
  /** @type {DiagramConnection} */
  const connection = { from, to };
  if (str(raw.label)) connection.label = str(raw.label);
  return connection;
}

/**
 * @param {unknown} raw
 * @returns {DiagramGroup | null}
 */
export function cleanGroup(raw) {
  if (!isObject(raw)) return null;
  const id = str(raw.id);
  const label = str(raw.label);
  if (!id || !label || !Array.isArray(raw.children)) return null;
  /** @type {DiagramGroup} */
  const group = { id, label, children: raw.children.map((c) => str(c)).filter(Boolean) };
  const type = str(raw.type).toLowerCase();
  if (type) group.type = type;
  return group;
}

/**
 * @param {unknown} raw
 * @returns {DiagramLayout | undefined}
 */
function cleanLayout(raw) {
  if (!isObject(raw) || !isObject(raw.nodes)) return undefined;
  /** @type {Record<string, {x: number, y: number}>} */
  const nodes = {};
  for (const [id, pos] of Object.entries(raw.nodes)) {
    if (isObject(pos) && Number.isFinite(pos.x) && Number.isFinite(pos.y)) nodes[id] = { x: Number(pos.x), y: Number(pos.y) };
  }
  return { nodes };
}

/**
 * Normalize loosely-typed diagram input (LLM output or stored data) into a Diagram.
 * Invalid entries are dropped; provider is inferred through the optional registry.
 * @param {unknown} raw
 * @param {{ inferProvider?: (node: DiagramNode) => string | undefined }} [registry]
 * @returns {Diagram}
 */
export function normalizeDiagram(raw, registry) {
  const source = isObject(raw) ? raw : {};
  const nodes = (Array.isArray(source.nodes) ? source.nodes : []).map(cleanNode).filter((n) => n !== null);
  if (registry?.inferProvider) {
    for (const node of nodes) {
      if (!node.provider) {
        const provider = registry.inferProvider(node);
        if (provider) node.provider = provider;
      }
    }
  }
  /** @type {Diagram} */
  const diagram = {
    title: str(source.title),
    nodes,
    connections: (Array.isArray(source.connections) ? source.connections : []).map(cleanConnection).filter((c) => c !== null),
  };
  const groups = (Array.isArray(source.groups) ? source.groups : []).map(cleanGroup).filter((g) => g !== null);
  if (groups.length > 0) diagram.groups = groups;
  const layout = cleanLayout(source.layout);
  if (layout) diagram.layout = layout;
  return diagram;
}

/**
 * Structural integrity check (ids, references, group membership). Returns an error message or null.
 * @param {unknown} data
 * @returns {string | null}
 */
export function checkIntegrity(data) {
  if (!isObject(data) || typeof data.title !== "string" || !Array.isArray(data.nodes) || !Array.isArray(data.connections)) {
    return "Diagram must include title, nodes, and connections";
  }
  if (data.nodes.length === 0) return "Diagram must include at least one node";
  const nodeIds = new Set();
  for (const node of data.nodes) {
    if (!isObject(node)) return "Every node must be an object";
    if (typeof node.id !== "string" || !node.id) return "Every node must have a non-empty id";
    if (nodeIds.has(node.id)) return `Duplicate node id: ${node.id}`;
    if (typeof node.label !== "string" || !node.label) return `Node ${node.id} must have a non-empty label`;
    nodeIds.add(node.id);
  }
  for (const connection of data.connections) {
    if (!isObject(connection)) return "Every connection must be an object";
    if (!nodeIds.has(connection.from) || !nodeIds.has(connection.to)) {
      return `Connection ${connection.from} -> ${connection.to} references a missing node`;
    }
  }
  const groupIds = new Set();
  const grouped = new Set();
  for (const group of Array.isArray(data.groups) ? data.groups : []) {
    if (!isObject(group)) return "Every group must be an object";
    if (typeof group.id !== "string" || !group.id) return "Every group must have a non-empty id";
    if (groupIds.has(group.id)) return `Duplicate group id: ${group.id}`;
    if (!Array.isArray(group.children)) return `Group ${group.id} must have children`;
    for (const child of group.children) {
      if (!nodeIds.has(child)) return `Group ${group.id} references missing node ${child}`;
      if (grouped.has(child)) return `Node ${child} appears in more than one group`;
      grouped.add(child);
    }
    groupIds.add(group.id);
  }
  return null;
}

/**
 * The parts of a diagram that define its architecture (layout excluded).
 * @param {unknown} data
 */
export function structuralSnapshot(data) {
  if (!isObject(data)) return null;
  return {
    title: data.title ?? null,
    nodes: data.nodes ?? [],
    connections: data.connections ?? [],
    groups: data.groups ?? [],
  };
}
