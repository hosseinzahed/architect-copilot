// @ts-check
// Structural diagram → styled draw.io (mxGraph) XML.
// Ported from archiverge (MIT, https://github.com/hosseinzahed/archiverge)
// src/renderer/src/utils/drawioGenerator.ts: generateDrawioXml. Icons are resolved through the
// provider registry (pack icons → allow-listed draw.io library URLs → generic keyword icons →
// category-colored rounded rectangle). Node, group and title cells carry metadata attributes in
// <object> wrappers so edits made in draw.io can be mapped back onto the model (see sync.mjs).
// Labels are plain text in the model but HTML in draw.io (html=1), so they are HTML-escaped.
import { deflateRawSync } from "node:zlib";
import { computeLayout, ICON_SIZE, NODE_H, NODE_W, ORIGIN, TITLE_OFFSET } from "./layout.mjs";
import { escapeHtmlText, escapeXml, hash36 } from "./util.mjs";

/**
 * @typedef {import("./model.mjs").Diagram} Diagram
 * @typedef {import("./model.mjs").DiagramNode} DiagramNode
 * @typedef {Object} DrawioRegistry
 * @property {(node: DiagramNode) => ({ type: "image", uri: string, title?: string } | undefined)} [resolveShape]
 * @property {(node: DiagramNode) => string | undefined} [categoryOf]
 * @property {(group: { id: string, label: string, type?: string }) => boolean} [isNetworkGroup]
 * @property {(type: string | undefined) => ({ fill: string, stroke: string } | undefined)} [groupType]
 */

/** @type {Record<string, [string, string]>} */
const CATEGORY_COLORS = {
  compute: ["#dae8fc", "#6c8ebf"],
  web: ["#dae8fc", "#6c8ebf"],
  networking: ["#fff2cc", "#d6b656"],
  database: ["#d5e8d4", "#82b366"],
  storage: ["#e1d5e7", "#9673a6"],
  messaging: ["#f8cecc", "#b85450"],
  integration: ["#fff2cc", "#d6b656"],
  security: ["#ffe6cc", "#d79b00"],
  monitoring: ["#f5f5f5", "#666666"],
  management: ["#f5f5f5", "#666666"],
  ai: ["#e6d0de", "#996185"],
  analytics: ["#dae8fc", "#6c8ebf"],
  devops: ["#d0e0e3", "#56929c"],
  iot: ["#d5e8d4", "#82b366"],
};
const DEFAULT_COLORS = /** @type {[string, string]} */ (["#f5f5f5", "#333333"]);

/** @type {Record<string, string>} */
const TIER_CATEGORY = {
  edge: "networking",
  compute: "compute",
  integration: "messaging",
  ai: "ai",
  data: "database",
  storage: "storage",
  security: "security",
  monitoring: "monitoring",
  observability: "monitoring",
  devops: "devops",
  support: "management",
};

const HIGHLIGHT = "#e11d48";
const FONT = "fontFamily=Helvetica;";

/** @param {string} hex */
function darkenColor(hex) {
  const c = hex.replace("#", "");
  if (c.length !== 6) return "#6c8ebf";
  const channel = (/** @type {number} */ i) => Math.max(0, parseInt(c.slice(i, i + 2), 16) - 40).toString(16).padStart(2, "0");
  return `#${channel(0)}${channel(2)}${channel(4)}`;
}

/**
 * Stable, collision-free draw.io cell id.
 * @param {string} prefix
 * @param {string} raw
 */
export function cellId(prefix, raw) {
  const safe = raw.replace(/[^A-Za-z0-9_.:-]/g, "_");
  return `${prefix}-${safe || "item"}-${hash36(raw)}`;
}

/**
 * @param {Record<string, string | undefined>} attrs
 */
function attrString(attrs) {
  return Object.entries(attrs)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => ` ${k}="${escapeXml(String(v)).replace(/\r?\n/g, "&#10;")}"`)
    .join("");
}

/** @param {DiagramNode} node */
function tooltipFor(node) {
  const lines = [node.service, ...Object.entries(node.properties ?? {}).map(([k, v]) => `${k}: ${v}`)].filter(Boolean);
  return lines.join("\n");
}

/**
 * @param {Diagram} diagram
 * @param {{ registry?: DrawioRegistry, highlight?: Iterable<string> }} [options]
 * @returns {string} An <mxGraphModel> document.
 */
export function generateDrawioXml(diagram, options = {}) {
  const registry = options.registry ?? {};
  const highlight = new Set(options.highlight ?? []);
  const layout = computeLayout(diagram, registry);
  const titleOffset = diagram.title ? TITLE_OFFSET : 0;
  /** @type {string[]} */
  const cells = [];

  if (diagram.title) {
    cells.push(
      `<mxCell id="title" value="${escapeXml(escapeHtmlText(diagram.title))}" style="text;html=1;align=left;verticalAlign=middle;fontSize=18;fontStyle=1;${FONT}resizable=0;whiteSpace=nowrap;overflow=visible;strokeColor=none;fillColor=none;" vertex="1" parent="1">` +
        `<mxGeometry x="${ORIGIN}" y="${ORIGIN}" width="600" height="30" as="geometry"/></mxCell>`,
    );
  }

  /** @type {Record<string, string>} */
  const groupCellIds = {};
  for (const cluster of layout.groupClusters) {
    const gid = cellId("group", cluster.key);
    groupCellIds[cluster.key] = gid;
    const gt = registry.groupType?.(cluster.type);
    const network = registry.isNetworkGroup ? registry.isNetworkGroup({ id: cluster.groupId, label: cluster.label, type: cluster.type }) : false;
    const fill = gt?.fill ?? (network ? "#fff2cc" : "#dae8fc");
    const stroke = gt?.stroke ?? darkenColor(fill);
    const style =
      `rounded=0;arcSize=3;whiteSpace=wrap;html=1;fillColor=${fill};fillOpacity=40;strokeColor=${stroke};strokeWidth=1.5;dashed=1;dashPattern=8 4;` +
      `verticalAlign=top;align=left;spacingLeft=8;fontStyle=1;fontSize=13;${FONT}container=1;collapsible=0;swimlane=0;`;
    cells.push(
      `<object id="${gid}"${attrString({ label: escapeHtmlText(cluster.label), groupId: cluster.groupId, groupType: cluster.type })}>` +
        `<mxCell style="${escapeXml(style)}" vertex="1" parent="1">` +
        `<mxGeometry x="${cluster.x}" y="${cluster.y + titleOffset}" width="${cluster.w}" height="${cluster.h}" as="geometry"/></mxCell></object>`,
    );
  }

  /** @type {Record<string, string>} */
  const nodeCellIds = {};
  for (const node of diagram.nodes) {
    const pos = layout.relPositions[node.id];
    if (!pos) continue;
    const nid = cellId("node", node.id);
    nodeCellIds[node.id] = nid;
    const parent = groupCellIds[layout.nodeClusterKeys[node.id] ?? ""] ?? "1";
    const yOff = parent === "1" ? titleOffset : 0;
    const shape = registry.resolveShape?.(node);
    const marked = highlight.has(node.id);
    const attrs = attrString({
      label: escapeHtmlText(node.label),
      nodeId: node.id,
      provider: node.provider,
      service: node.service,
      iconId: node.iconId,
      tier: node.tier,
      tooltip: tooltipFor(node),
    });
    let style;
    let geometry;
    if (shape) {
      style =
        `shape=image;imageAspect=0;aspect=fixed;html=1;align=center;verticalLabelPosition=bottom;verticalAlign=top;whiteSpace=wrap;` +
        `fontSize=11;${FONT}image=${shape.uri};` +
        (marked ? `imageBorder=${HIGHLIGHT};strokeWidth=3;` : "");
      geometry = `<mxGeometry x="${pos.x + (NODE_W - ICON_SIZE) / 2}" y="${pos.y + yOff}" width="${ICON_SIZE}" height="${ICON_SIZE}" as="geometry"/>`;
    } else {
      const category = registry.categoryOf?.(node) ?? TIER_CATEGORY[node.tier ?? ""];
      const [fill, stroke] = (category && CATEGORY_COLORS[category]) || DEFAULT_COLORS;
      style =
        `rounded=1;whiteSpace=wrap;html=1;arcSize=20;fillColor=${fill};strokeColor=${marked ? HIGHLIGHT : stroke};` +
        `${FONT}fontSize=11;shadow=0;strokeWidth=${marked ? 3 : 1.5};`;
      geometry = `<mxGeometry x="${pos.x}" y="${pos.y + yOff}" width="${NODE_W}" height="${NODE_H}" as="geometry"/>`;
    }
    cells.push(`<object id="${nid}"${attrs}><mxCell style="${escapeXml(style)}" vertex="1" parent="${parent}">${geometry}</mxCell></object>`);
  }

  /** @type {Map<string, number>} */
  const seenEdges = new Map();
  for (const conn of diagram.connections) {
    const src = nodeCellIds[conn.from];
    const tgt = nodeCellIds[conn.to];
    if (!src || !tgt) continue;
    const base = `${conn.from}->${conn.to}`;
    const occurrence = seenEdges.get(base) ?? 0;
    seenEdges.set(base, occurrence + 1);
    const eid = cellId("edge", occurrence === 0 ? base : `${base}#${occurrence}`);
    const style =
      `edgeStyle=orthogonalEdgeStyle;orthogonalLoop=1;jettySize=auto;rounded=1;strokeWidth=1.5;strokeColor=#666666;` +
      `endArrow=blockThin;endFill=1;fontSize=10;${FONT}labelBackgroundColor=default;html=1;`;
    cells.push(
      `<mxCell id="${eid}" value="${escapeXml(escapeHtmlText(conn.label ?? ""))}" style="${escapeXml(style)}" edge="1" parent="1" source="${src}" target="${tgt}">` +
        `<mxGeometry relative="1" as="geometry"/></mxCell>`,
    );
  }

  return (
    `<mxGraphModel adaptiveColors="auto" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="0" pageScale="1" math="0" shadow="0">` +
    `<root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells.join("")}</root></mxGraphModel>`
  );
}

/**
 * Wrap an <mxGraphModel> in an uncompressed <mxfile> (the .drawio file format).
 * @param {string} modelXml
 * @param {string} [name]
 */
export function toMxFile(modelXml, name = "Architecture") {
  return `<mxfile host="architect-copilot" agent="architect-copilot"><diagram id="architecture" name="${escapeXml(name)}">${modelXml}</diagram></mxfile>`;
}

/**
 * Link that opens the diagram in the draw.io web editor (data stays in the URL fragment).
 * @param {string} xml mxfile or mxGraphModel XML
 */
export function drawioShareUrl(xml) {
  const compressed = deflateRawSync(Buffer.from(encodeURIComponent(xml), "utf8")).toString("base64");
  return `https://app.diagrams.net/#R${encodeURIComponent(compressed)}`;
}

/**
 * Convert a node cell's absolute geometry back to the layout position the generator used.
 * @param {{ x: number, y: number, width: number }} geometry absolute cell geometry
 * @param {boolean} hasTitle
 */
export function layoutPositionFromCell(geometry, hasTitle) {
  return {
    x: Math.round(geometry.x + geometry.width / 2 - NODE_W / 2),
    y: Math.round(geometry.y - (hasTitle ? TITLE_OFFSET : 0)),
  };
}
