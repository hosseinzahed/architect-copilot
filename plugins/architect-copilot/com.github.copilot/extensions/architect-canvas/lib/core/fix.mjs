// @ts-check
// Deterministic structural and visual repair for diagrams.
// Ported from archiverge (MIT, https://github.com/hosseinzahed/archiverge)
// src/main/tools/diagramFix.ts: fixDiagramLayout. Platform knowledge (tier inference, entry
// points, network group types, icon catalogs) comes from the provider registry.
import { VALID_TIERS } from "./model.mjs";
import { clone, deepEqual, isObject, makeUniqueId, slugify, str, uniqueOrdered } from "./util.mjs";

/**
 * @typedef {import("./model.mjs").Diagram} Diagram
 * @typedef {import("./model.mjs").DiagramNode} DiagramNode
 * @typedef {Object} FixRegistry
 * @property {(node: DiagramNode) => string | undefined} [inferTier]
 * @property {(node: DiagramNode) => Set<string>} [capabilitiesOf]
 * @property {(node: DiagramNode) => string | undefined} [inferProvider]
 * @property {(provider: string | undefined, iconId: string | undefined) => unknown} [findIcon]
 * @property {(name: string | undefined) => ({ pack: { id: string }, service: { iconId?: string } } | undefined)} [findService]
 * @property {(type: string | undefined) => unknown} [groupType]
 * @property {(group: { id: string, label: string }) => string | undefined} [inferGroupType]
 * @property {(id: string) => unknown} [get]
 * @property {(url: string) => boolean} [isAllowedLibraryUrl]
 *
 * @typedef {Object} FixResult
 * @property {"no_diagram" | "fixed" | "clean"} status
 * @property {boolean} changed
 * @property {Diagram | null} data
 * @property {string} summary
 * @property {string} markdown
 * @property {string[]} issues
 * @property {string[]} fixes
 */

const CLIENT_WORDS = ["user", "users", "browser", "client", "customer", "customers"];
const PUBLIC_APP_WORDS = ["static web app", "frontend", "front end", "web app", "website", "portal"];

/** @param {Record<string, any>} node */
function nodeText(node) {
  return ` ${`${node.tier ?? ""} ${node.service ?? ""} ${node.label ?? ""}`.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
}

/**
 * Repair a diagram: unique ids, valid tiers, known icons and providers, valid edges and groups,
 * client traffic routed through edge services, group types inferred, and (optionally) a fresh layout.
 * @param {unknown} input
 * @param {{ registry?: FixRegistry, focus?: string | null, resetLayout?: boolean }} [options]
 * @returns {FixResult}
 */
export function fixDiagram(input, options = {}) {
  const { registry = {}, focus = null, resetLayout = true } = options;
  if (!isObject(input)) {
    return {
      status: "no_diagram",
      changed: false,
      data: null,
      summary: "No architecture diagram is available to fix.",
      markdown: "No architecture diagram is available. Render a diagram first.",
      issues: ["No current architecture diagram data"],
      fixes: [],
    };
  }
  /** @type {Record<string, any>} */
  const data = clone(input);
  /** @type {string[]} */
  const issues = [];
  /** @type {string[]} */
  const fixes = [];

  if (!Array.isArray(data.nodes)) {
    data.nodes = [];
    issues.push("Diagram nodes were missing or invalid");
    fixes.push("Initialized an empty node list");
  }
  if (!Array.isArray(data.connections)) {
    data.connections = [];
    issues.push("Diagram connections were missing or invalid");
    fixes.push("Initialized an empty connection list");
  }
  let groups = data.groups;
  if (groups != null && !Array.isArray(groups)) {
    issues.push("Diagram groups were invalid");
    fixes.push("Dropped invalid group metadata");
    groups = [];
  }
  groups ??= [];

  /** @type {Map<string, string>} */
  const idMap = new Map();
  /** @type {Set<string>} */
  const usedNodeIds = new Set();
  /** @type {Record<string, any>[]} */
  const nodes = [];
  data.nodes.forEach((/** @type {unknown} */ rawNode, /** @type {number} */ index) => {
    if (!isObject(rawNode)) {
      issues.push("A non-object node was present");
      fixes.push("Dropped invalid node entry");
      return;
    }
    const rawId = str(rawNode.id);
    let label = str(rawNode.label);
    if (!label) {
      label = rawId || `Node ${index + 1}`;
      issues.push(`Node at position ${index + 1} had no label`);
      fixes.push(`Assigned label '${label}'`);
    }
    let nodeId = rawId || slugify(label) || `node-${index + 1}`;
    if (usedNodeIds.has(nodeId)) {
      const unique = makeUniqueId(nodeId, usedNodeIds);
      issues.push(`Duplicate node id '${nodeId}'`);
      fixes.push(`Renamed duplicate node id to '${unique}'`);
      nodeId = unique;
    }
    usedNodeIds.add(nodeId);
    if (rawId && !idMap.has(rawId)) idMap.set(rawId, nodeId);
    /** @type {Record<string, any>} */
    const node = { ...rawNode, id: nodeId, label };

    if (node.provider && registry.get && !registry.get(str(node.provider).toLowerCase())) {
      issues.push(`Node '${label}' referenced unknown provider '${node.provider}'`);
      delete node.provider;
      fixes.push(`Cleared unknown provider on '${label}'`);
    }
    if (!node.provider && registry.inferProvider) {
      const provider = registry.inferProvider(/** @type {DiagramNode} */ (node));
      if (provider) node.provider = provider;
    }
    if (node.iconId && registry.findIcon && !registry.findIcon(node.provider, node.iconId)) {
      const svc = registry.findService?.(node.service);
      const replacement = svc?.service.iconId;
      issues.push(`Node '${label}' used unknown iconId '${node.iconId}'`);
      if (replacement) {
        node.iconId = replacement;
        node.provider = svc.pack.id;
        fixes.push(`Mapped '${label}' to iconId '${replacement}' from its service`);
      } else {
        delete node.iconId;
        fixes.push(`Removed unknown iconId from '${label}'`);
      }
    }
    if (!node.iconId && registry.findService && registry.findIcon) {
      const svc = registry.findService(node.service);
      if (svc?.service.iconId && registry.findIcon(svc.pack.id, svc.service.iconId)) {
        node.iconId = svc.service.iconId;
        node.provider ??= svc.pack.id;
        issues.push(`Node '${label}' had no iconId`);
        fixes.push(`Assigned iconId '${svc.service.iconId}' to '${label}'`);
      }
    }
    if (node.iconUrl && registry.isAllowedLibraryUrl && !registry.isAllowedLibraryUrl(str(node.iconUrl))) {
      issues.push(`Node '${label}' used an iconUrl outside the draw.io shape libraries`);
      delete node.iconUrl;
      fixes.push(`Removed disallowed iconUrl from '${label}'`);
    }

    const tier = str(node.tier).toLowerCase();
    if (!VALID_TIERS.has(tier)) {
      const inferred = registry.inferTier?.(/** @type {DiagramNode} */ (node));
      if (inferred) {
        node.tier = inferred;
        issues.push(`Node '${label}' had missing or invalid tier '${tier || "(none)"}'`);
        fixes.push(`Assigned '${inferred}' tier to '${label}'`);
      } else if ("tier" in node) {
        delete node.tier;
      }
    } else {
      node.tier = tier;
    }
    nodes.push(node);
  });
  data.nodes = nodes;

  /** @type {Record<string, any>[]} */
  const connections = [];
  /** @type {Set<string>} */
  const seenEdges = new Set();
  for (const rawEdge of data.connections) {
    if (!isObject(rawEdge)) {
      issues.push("A non-object connection was present");
      fixes.push("Dropped invalid connection entry");
      continue;
    }
    const rawFrom = str(rawEdge.from);
    const rawTo = str(rawEdge.to);
    const src = idMap.get(rawFrom) ?? rawFrom;
    const dst = idMap.get(rawTo) ?? rawTo;
    if (!usedNodeIds.has(src) || !usedNodeIds.has(dst)) {
      issues.push(`Connection '${rawFrom || "?"}' -> '${rawTo || "?"}' referenced a missing node`);
      fixes.push("Dropped connection with missing endpoint");
      continue;
    }
    if (src === dst) {
      issues.push(`Connection '${src}' referenced the same node on both ends`);
      fixes.push("Dropped self-loop connection");
      continue;
    }
    const label = str(rawEdge.label);
    const key = JSON.stringify([src, dst, label]);
    if (seenEdges.has(key)) {
      issues.push(`Duplicate connection '${src}' -> '${dst}'`);
      fixes.push("Dropped duplicate connection");
      continue;
    }
    seenEdges.add(key);
    connections.push(label ? { from: src, to: dst, label } : { from: src, to: dst });
  }
  data.connections = routeClientsThroughEdgeServices(nodes, connections, registry, issues, fixes);

  /** @type {Record<string, any>[]} */
  const repairedGroups = [];
  /** @type {Set<string>} */
  const usedGroupIds = new Set();
  /** @type {Set<string>} */
  const groupedNodes = new Set();
  groups.forEach((/** @type {unknown} */ rawGroup, /** @type {number} */ index) => {
    if (!isObject(rawGroup)) {
      issues.push("A non-object group was present");
      fixes.push("Dropped invalid group entry");
      return;
    }
    const label = str(rawGroup.label) || str(rawGroup.id) || `Zone ${index + 1}`;
    let groupId = str(rawGroup.id) || slugify(label) || `group-${index + 1}`;
    if (usedGroupIds.has(groupId)) {
      const unique = makeUniqueId(groupId, usedGroupIds);
      issues.push(`Duplicate group id '${groupId}'`);
      fixes.push(`Renamed duplicate group id to '${unique}'`);
      groupId = unique;
    }
    usedGroupIds.add(groupId);
    if (!Array.isArray(rawGroup.children)) {
      issues.push(`Group '${label}' had invalid children`);
      fixes.push(`Dropped group '${label}'`);
      return;
    }
    /** @type {string[]} */
    const children = [];
    for (const child of rawGroup.children) {
      const childId = idMap.get(str(child)) ?? str(child);
      if (!usedNodeIds.has(childId) || children.includes(childId)) continue;
      if (groupedNodes.has(childId)) {
        issues.push(`Node '${childId}' appeared in more than one group`);
        fixes.push(`Kept '${childId}' only in its first group`);
        continue;
      }
      children.push(childId);
      groupedNodes.add(childId);
    }
    if (children.length === 0) {
      issues.push(`Group '${label}' had no valid child nodes`);
      fixes.push(`Dropped empty group '${label}'`);
      return;
    }
    /** @type {Record<string, any>} */
    const group = { id: groupId, label, children };
    const type = str(rawGroup.type).toLowerCase();
    const known = type && (!registry.groupType || registry.groupType(type));
    if (known) {
      group.type = type;
    } else {
      const inferred = registry.inferGroupType?.({ id: groupId, label });
      if (type) issues.push(`Group '${label}' had unknown type '${type}'`);
      if (inferred) {
        group.type = inferred;
        fixes.push(`Marked group '${label}' as '${inferred}'`);
      } else if (type) {
        fixes.push(`Cleared unknown type on group '${label}'`);
      }
    }
    repairedGroups.push(group);
  });
  if (repairedGroups.length > 0) data.groups = repairedGroups;
  else delete data.groups;

  if (resetLayout) {
    if (isObject(data.layout)) {
      issues.push("Stored layout coordinates may be stale");
      fixes.push("Reset layout so the renderer computes a fresh compact layout");
    } else {
      fixes.push("Requested a fresh compact layout");
    }
    delete data.layout;
  }

  const changed = !deepEqual(snapshotWithLayout(data), snapshotWithLayout(input)) || (resetLayout && fixes.length > 0);
  const summary = buildSummary(issues, fixes);
  return {
    status: changed ? "fixed" : "clean",
    changed,
    data: /** @type {Diagram} */ (data),
    summary,
    markdown: markdownReport(summary, issues, fixes, focus),
    issues,
    fixes,
  };
}

/**
 * @param {Record<string, any>[]} nodes
 * @param {Record<string, any>[]} connections
 * @param {FixRegistry} registry
 * @param {string[]} issues
 * @param {string[]} fixes
 */
function routeClientsThroughEdgeServices(nodes, connections, registry, issues, fixes) {
  const caps = (/** @type {Record<string, any>} */ node) => registry.capabilitiesOf?.(/** @type {DiagramNode} */ (node)) ?? new Set();
  const isEdge = (/** @type {Record<string, any>} */ node) => caps(node).has("entry-point");
  const isClient = (/** @type {Record<string, any>} */ node) =>
    str(node.tier).toLowerCase() === "client" || (!node.tier && CLIENT_WORDS.some((w) => nodeText(node).includes(` ${w} `)));
  const isPublicApp = (/** @type {Record<string, any>} */ node) => {
    const tier = str(node.tier).toLowerCase();
    return ["compute", "web"].includes(tier) || PUBLIC_APP_WORDS.some((w) => nodeText(node).includes(` ${w} `));
  };
  const edgeNodes = nodes.filter(isEdge);
  if (edgeNodes.length === 0) return connections;
  const byId = new Map(nodes.map((n) => [String(n.id), n]));
  const find = (/** @type {string} */ from, /** @type {string} */ to) => connections.find((c) => c.from === from && c.to === to) ?? null;
  /** @type {Record<string, any>[]} */
  const next = [];
  for (const connection of connections) {
    const source = byId.get(connection.from);
    const target = byId.get(connection.to);
    if (!source || !target || !isClient(source) || isEdge(target) || !isPublicApp(target)) {
      next.push(connection);
      continue;
    }
    // Use the entry point that already serves the target, else the only entry point that serves
    // nothing yet. Never insert a gateway that fronts another app into this connection.
    const unused = edgeNodes.filter((e) => !connections.some((c) => c.from === String(e.id)) && !next.some((c) => c.from === String(e.id)));
    const edge = edgeNodes.find((e) => find(String(e.id), String(target.id)) || next.some((c) => c.from === String(e.id) && c.to === String(target.id))) ?? (unused.length === 1 ? unused[0] : undefined);
    if (!edge) {
      next.push(connection);
      issues.push(`Direct client-to-app connection bypasses the entry points: ${source.label} -> ${target.label}. Review which entry point should front it.`);
      continue;
    }
    const edgeId = String(edge.id);
    const label = str(connection.label);
    next.push(label ? { from: connection.from, to: edgeId, label } : { from: connection.from, to: edgeId });
    if (!find(edgeId, connection.to)) {
      next.push({ from: edgeId, to: connection.to, label: caps(edge).has("ingress-protection") ? "Protected HTTPS" : label || "HTTPS" });
    }
    issues.push(`Direct client-to-app connection bypassed the edge: ${source.label} -> ${target.label}`);
    fixes.push(`Routed ${source.label} through ${edge.label} before ${target.label}`);
  }
  /** @type {Set<string>} */
  const seen = new Set();
  return next.filter((c) => {
    const key = JSON.stringify([c.from, c.to, c.label ?? ""]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** @param {unknown} data */
function snapshotWithLayout(data) {
  if (!isObject(data)) return null;
  return { title: data.title ?? null, nodes: data.nodes ?? [], connections: data.connections ?? [], groups: data.groups ?? [], layout: data.layout ?? null };
}

/**
 * @param {string[]} issues
 * @param {string[]} fixes
 */
function buildSummary(issues, fixes) {
  if (issues.length === 0) return "No structural issues found; requested a fresh compact layout.";
  const visible = uniqueOrdered(fixes.slice(0, 3)).join("; ");
  const suffix = fixes.length > 3 ? ` (+${fixes.length - 3} more)` : "";
  return `Fixed ${issues.length} diagram issue${issues.length === 1 ? "" : "s"}: ${visible}${suffix}.`;
}

/**
 * @param {string} summary
 * @param {string[]} issues
 * @param {string[]} fixes
 * @param {string | null} focus
 */
function markdownReport(summary, issues, fixes, focus) {
  const lines = ["## Diagram fix report", "", summary, ""];
  if (focus?.trim()) lines.push("## Requested focus", "", focus.trim(), "");
  lines.push("## Issues found", "");
  if (issues.length > 0) for (const issue of uniqueOrdered(issues)) lines.push(`- ${issue}`);
  else lines.push("- No structural issues were found.");
  lines.push("", "## Fixes applied", "");
  for (const fix of uniqueOrdered(fixes)) lines.push(`- ${fix}`);
  return lines.join("\n").trim();
}
