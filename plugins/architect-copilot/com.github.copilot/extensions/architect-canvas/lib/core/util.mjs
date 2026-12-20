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
