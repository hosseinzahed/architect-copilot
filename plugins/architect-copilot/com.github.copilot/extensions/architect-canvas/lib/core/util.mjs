// @ts-check
// Small shared helpers used across the core engine. No provider-specific logic.

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
export function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Falsy → "", otherwise the stringified, trimmed value.
 * @param {unknown} value
 */
export function str(value) {
  return value ? String(value).trim() : "";
}

/**
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function clone(value) {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

/**
 * @param {unknown} a
 * @param {unknown} b
 */
export function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * @param {string} value
 * @param {number} [max]
 */
export function slugify(value, max = 48) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
}

/**
 * @param {string} base
 * @param {Set<string>} used
 */
export function makeUniqueId(base, used) {
  let index = 2;
  let candidate = `${base}-${index}`;
  while (used.has(candidate)) {
    index += 1;
    candidate = `${base}-${index}`;
  }
  return candidate;
}

/** @param {string} value */
export function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Plain text as HTML text content (for draw.io labels, which are HTML when the style has html=1).
 * @param {string} value
 */
export function escapeHtmlText(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Order-preserving de-duplication.
 * @param {string[]} values
 */
export function uniqueOrdered(values) {
  return [...new Set(values)];
}

/**
 * Stable djb2 hash in base 36.
 * @param {string} value
 */
export function hash36(value) {
  let h = 5381;
  for (let i = 0; i < value.length; i++) h = ((h << 5) + h + value.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/**
 * Lower-case text with punctuation collapsed to single spaces, for keyword matching.
 * @param {string} value
 */
export function normalizeText(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const NEGATIVE_VALUES = new Set(["", "false", "no", "none", "disabled", "disable", "off", "0", "n a", "na", "null", "not configured", "not enabled", "unset"]);

/**
 * True when a node property value declares a control as present (e.g. "enabled", "true",
 * "zone-redundant"). Explicitly negative values such as "disabled", "none" or "false" are not.
 * @param {unknown} value
 */
export function isAffirmative(value) {
  if (value === undefined || value === null || value === false) return false;
  return !NEGATIVE_VALUES.has(normalizeText(String(value)));
}

/**
 * Break cycles in a directed graph: a depth-first search from `roots` (in order) keeps every edge
 * except back edges, which close a cycle. Only nodes reachable from the roots appear in the result.
 * @param {Iterable<string>} roots
 * @param {Map<string, string[]>} out adjacency list
 * @returns {Map<string, string[]>} acyclic adjacency list
 */
export function acyclicEdges(roots, out) {
  /** @type {Map<string, string[]>} */
  const dag = new Map();
  /** @type {Map<string, number>} 1 = on the DFS stack, 2 = finished */
  const color = new Map();
  for (const root of roots) {
    if (color.has(root)) continue;
    color.set(root, 1);
    dag.set(root, []);
    /** @type {Array<[string, number]>} */
    const stack = [[root, 0]];
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const targets = out.get(top[0]) ?? [];
      if (top[1] >= targets.length) {
        color.set(top[0], 2);
        stack.pop();
        continue;
      }
      const target = targets[top[1]++];
      const state = color.get(target);
      if (state === 1) continue;
      dag.get(top[0])?.push(target);
      if (state === undefined) {
        color.set(target, 1);
        dag.set(target, []);
        stack.push([target, 0]);
      }
    }
  }
  return dag;
}

/**
 * Longest-path rank of every node in an acyclic adjacency list (nodes without incoming edges get 0).
 * @param {Map<string, string[]>} dag
 * @returns {Map<string, number>}
 */
export function longestPathRanks(dag) {
  /** @type {Map<string, number>} */
  const pending = new Map([...dag.keys()].map((id) => [id, 0]));
  for (const targets of dag.values()) for (const t of targets) pending.set(t, (pending.get(t) ?? 0) + 1);
  const queue = [...pending].filter(([, n]) => n === 0).map(([id]) => id);
  /** @type {Map<string, number>} */
  const rank = new Map(queue.map((id) => [id, 0]));
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    const next = (rank.get(id) ?? 0) + 1;
    for (const target of dag.get(id) ?? []) {
      if (next > (rank.get(target) ?? 0)) rank.set(target, next);
      const left = (pending.get(target) ?? 0) - 1;
      pending.set(target, left);
      if (left === 0) queue.push(target);
    }
  }
  return rank;
}
