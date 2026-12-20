// @ts-check
// Shared test helpers: library paths and small XML geometry readers for generated draw.io XML.
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const EXT_DIR = path.join(ROOT, "plugins", "architect-copilot", "com.github.copilot", "extensions", "architect-canvas");

/**
 * Import an extension module by its path relative to EXT_DIR. Dynamic import needs a file URL:
 * raw Windows paths (C:\...) are rejected with ERR_UNSUPPORTED_ESM_URL_SCHEME.
 * @param {string} relative
 * @returns {Promise<any>}
 */
export const importExt = (relative) => import(pathToFileURL(path.join(EXT_DIR, relative)).href);

/** @param {string} s */
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * @typedef {{ x: number, y: number, width: number, height: number }} Geometry
 */

/**
 * Geometry of a generated node cell by label (relative to its parent).
 * @param {string} xml
 * @param {string} label
 * @returns {(Geometry & { parent: string, style: string }) | null}
 */
export function nodeCell(xml, label) {
  const re = new RegExp(
    `<object id="[^"]+" label="${esc(label)}"[^>]*nodeId="[^"]*"[^>]*><mxCell style="([^"]*)" vertex="1" parent="([^"]+)"><mxGeometry x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"`,
  );
  const m = re.exec(xml);
  if (!m) return null;
  return { style: m[1], parent: m[2], x: Number(m[3]), y: Number(m[4]), width: Number(m[5]), height: Number(m[6]) };
}

/**
 * Geometries of group container cells with a given label.
 * @param {string} xml
 * @param {string} label
 * @returns {Array<Geometry & { id: string }>}
 */
export function groupCells(xml, label) {
  const re = new RegExp(
    `<object id="([^"]+)" label="${esc(label)}"[^>]*groupId="[^"]*"[^>]*><mxCell style="[^"]*container=1[^"]*" vertex="1" parent="1"><mxGeometry x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"`,
    "g",
  );
  /** @type {Array<Geometry & { id: string }>} */
  const out = [];
  let m;
  while ((m = re.exec(xml)) !== null) out.push({ id: m[1], x: Number(m[2]), y: Number(m[3]), width: Number(m[4]), height: Number(m[5]) });
  return out;
}

/**
 * Absolute geometry of a node cell (adds the parent group offset).
 * @param {string} xml
 * @param {string} label
 */
export function absoluteNode(xml, label) {
  const cell = nodeCell(xml, label);
  if (!cell) return null;
  if (cell.parent === "1") return cell;
  const parent = new RegExp(`<object id="${esc(cell.parent)}"[^>]*><mxCell[^>]*><mxGeometry x="([^"]+)" y="([^"]+)"`).exec(xml);
  return { ...cell, x: cell.x + Number(parent?.[1] ?? 0), y: cell.y + Number(parent?.[2] ?? 0) };
}
