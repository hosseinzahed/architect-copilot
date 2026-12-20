// @ts-check
// Deterministic Mermaid sequence diagram from the architecture graph.
// Ported from archiverge (MIT, https://github.com/hosseinzahed/archiverge)
// src/main/copilot/mermaid.ts: BFS ranking, at most 10 participants, sanitization, validation and
// a minimal fallback.
import { isObject } from "./util.mjs";

const MAX_PARTICIPANTS = 10;

/**
 * Remove characters that Mermaid treats as syntax (; : # " { } ( ) < > and newlines).
 * @param {string} text
 */
export function sanitizeMermaidText(text) {
  let out = String(text ?? "").replace(/[\r\n]/g, " ");
  for (const ch of ['"', ";", "#", "{", "}", "(", ")", "<", ">", ":"]) out = out.split(ch).join(" ");
  return out.split(/\s+/).filter(Boolean).join(" ").trim();
}

/** @param {unknown} value */
const s = (value) => (value == null ? "" : String(value));

/**
 * Render a Mermaid `sequenceDiagram` (fenced) from nodes and connections.
 * @param {string} title
 * @param {unknown[]} nodes
 * @param {unknown[]} connections
 */
export function generateMermaidSequence(title, nodes, connections) {
  /** @type {Map<string, Record<string, any>>} */
  const nodeById = new Map();
  for (const n of nodes) if (isObject(n) && s(n.id)) nodeById.set(s(n.id), n);

  /** @type {Array<[string, string, string]>} */
  const edges = [];
  const seen = new Set();
  for (const c of connections ?? []) {
    if (!isObject(c)) continue;
    const src = s(c.from).trim();
    const dst = s(c.to).trim();
    if (!src || !dst || src === dst || !nodeById.has(src) || !nodeById.has(dst)) continue;
    const msg = sanitizeMermaidText(s(c.label)) || "request";
    const key = JSON.stringify([src, dst, msg]);
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push([src, dst, msg]);
  }

  /** @type {Map<string, number>} */
  const nodeOrder = new Map();
  nodes.forEach((n, i) => {
    if (isObject(n)) nodeOrder.set(s(n.id), i);
  });

  /** @type {string[]} */
  let participantIds;
  /** @type {Map<string, number>} Flow depth of each node from the entry points. */
  const depth = new Map();
  if (edges.length > 0) {
    const connected = new Set();
    /** @type {Map<string, string[]>} */
    const outTargets = new Map();
    /** @type {Set<string>} */
    const hasIncoming = new Set();
    for (const [src, dst] of edges) {
      connected.add(src);
      connected.add(dst);
      outTargets.set(src, [...(outTargets.get(src) ?? []), dst]);
      hasIncoming.add(dst);
    }
    let entryPoints = [...connected].filter((n) => !hasIncoming.has(n));
    if (entryPoints.length === 0) entryPoints = [...nodeById.keys()].filter((id) => connected.has(id));
    for (const ep of entryPoints) depth.set(ep, 0);
    const visited = new Set(entryPoints);
    const queue = [...entryPoints];
    while (queue.length > 0) {
      const current = /** @type {string} */ (queue.shift());
      for (const target of outTargets.get(current) ?? []) {
        const d = (depth.get(current) ?? 0) + 1;
        if (!depth.has(target) || d > (depth.get(target) ?? 0)) depth.set(target, d);
        if (!visited.has(target)) {
          visited.add(target);
          queue.push(target);
        }
      }
    }
    const maxDepth = depth.size > 0 ? Math.max(...depth.values()) : 0;
    for (const n of connected) if (!depth.has(n)) depth.set(n, maxDepth + 1);
    participantIds = [...connected]
      .sort((a, b) => (depth.get(a) ?? 999) - (depth.get(b) ?? 999) || (nodeOrder.get(a) ?? 999) - (nodeOrder.get(b) ?? 999))
      .slice(0, MAX_PARTICIPANTS);
  } else {
    participantIds = [...nodeById.keys()].slice(0, MAX_PARTICIPANTS);
  }

  const participants = new Set(participantIds);
  const filtered = edges.filter(([src, dst]) => participants.has(src) && participants.has(dst));
  /** @type {Map<string, string>} */
  const aliasMap = new Map();
  const usedAliases = new Set();
  const makeAlias = (/** @type {string} */ nodeId) => {
    const base = [...nodeId].map((ch) => (/[\p{L}\p{N}]/u.test(ch) ? ch : "_")).join("").replace(/^_+|_+$/g, "") || "n";
    let candidate = base;
    let counter = 2;
    while (usedAliases.has(candidate)) candidate = `${base}${counter++}`;
    usedAliases.add(candidate);
    aliasMap.set(nodeId, candidate);
    return candidate;
  };

  const lines = ["```mermaid", "sequenceDiagram"];
  const safeTitle = sanitizeMermaidText(title);
  if (safeTitle) lines.push(`    title ${safeTitle}`);
  for (const pid of participantIds) {
    const alias = makeAlias(pid);
    const label = sanitizeMermaidText(s(nodeById.get(pid)?.label) || pid) || alias;
    lines.push(`    participant ${alias} as "${label}"`);
  }
  if (filtered.length === 0) {
    if (participantIds.length === 0) lines.push("    participant system as System", "    Note over system: No connections provided");
    else lines.push(`    Note over ${aliasMap.get(participantIds[0]) ?? "system"}: No connections provided`);
  } else {
    // Messages follow the flow from the entry points: by source depth, then destination depth,
    // then the original connection order.
    const ordered = filtered
      .map((edge, index) => ({ edge, index }))
      .sort(
        (a, b) =>
          (depth.get(a.edge[0]) ?? 0) - (depth.get(b.edge[0]) ?? 0) ||
          (depth.get(a.edge[1]) ?? 0) - (depth.get(b.edge[1]) ?? 0) ||
          a.index - b.index,
      )
      .map((x) => x.edge);
    for (const [src, dst, msg] of ordered) lines.push(`    ${aliasMap.get(src)}->>${aliasMap.get(dst)}: ${msg || "request"}`);
  }
  lines.push("```");
  const result = lines.join("\n");
  return validateMermaidSequence(result) ? result : mermaidFallback(title, participantIds.length);
}

/**
 * Lightweight syntax check for generated sequenceDiagram blocks.
 * @param {string} block
 */
export function validateMermaidSequence(block) {
  const body = block
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && l !== "```mermaid" && l !== "```");
  if (body.length === 0 || body[0] !== "sequenceDiagram") return false;
  const word = "[\\p{L}\\p{N}_]+";
  const valid = new RegExp(
    `^(sequenceDiagram|title .+|participant ${word} as ".+"|participant ${word} as ${word}|participant ${word}` +
      `|Note over [\\p{L}\\p{N}_,]+: .+|${word}->>${word}: .+|${word}-->>?${word}: .+)$`,
    "u",
  );
  return body.every((line) => valid.test(line));
}

/**
 * @param {string} title
 * @param {number} nodeCount
 */
export function mermaidFallback(title, nodeCount) {
  const safeTitle = sanitizeMermaidText(title || "Architecture") || "Architecture";
  return ["```mermaid", "sequenceDiagram", `    title ${safeTitle}`, "    participant A as System", `    Note over A: Diagram has ${nodeCount} components`, "```"].join("\n");
}

/**
 * Markdown document for sequence.md.
 * @param {import("./model.mjs").Diagram | null | undefined} diagram
 * @param {{ title?: string, version?: number }} [options]
 */
export function sequenceMarkdown(diagram, options = {}) {
  if (!diagram || !Array.isArray(diagram.nodes) || diagram.nodes.length === 0) return null;
  const title = options.title?.trim() || diagram.title || "Architecture sequence";
  const mermaid = generateMermaidSequence(title, diagram.nodes, diagram.connections ?? []);
  return [
    `# Sequence: ${sanitizeMermaidText(title)}`,
    "",
    `_Generated by architect-copilot from the architecture diagram${options.version ? ` (version ${options.version})` : ""}. It follows the connections from entry points; edit connection labels to change the messages._`,
    "",
    mermaid,
    "",
  ].join("\n");
}
