// @ts-check
// Single source of truth for the extension's advertised contributions. scripts/build-manifest.mjs
// writes the result to extension.json (read by the runtime while the extension is dormant), and a
// unit test fails if extension.json drifts from this definition.
import { DIAGRAM_SCHEMA, PATCH_OPERATIONS_SCHEMA } from "../core/model.mjs";

export const CANVAS_ID = "architect";
export const TABS = ["diagram", "questions", "assessment", "design", "sequence", "policies"];

const SLUG = { type: "string", description: "Design id (folder name under docs/architecture/), e.g. 'orders-api'." };

const REQUIREMENTS_SCHEMA = {
  type: "object",
  description: "Requirements extracted from the prompt or issue.",
  properties: {
    functional: { type: "array", items: { type: "string" } },
    nonFunctional: { type: "array", items: { type: "string" }, description: "Scale, availability, RTO/RPO, latency, compliance, data residency, budget." },
    constraints: { type: "array", items: { type: "string" } },
    assumptions: { type: "array", items: { type: "string" } },
  },
};

const SOURCE_SCHEMA = {
  type: "object",
  description: "Where the request came from. For issues pass repo ('owner/name'), number, url and title.",
  properties: {
    type: { type: "string", enum: ["issue", "prompt"] },
    repo: { type: "string" },
    number: { type: "integer" },
    url: { type: "string" },
    title: { type: "string" },
    text: { type: "string", description: "Original prompt text (prompt source)." },
  },
  required: ["type"],
};

/** @type {Array<{ name: string, description: string, parameters: Record<string, unknown>, skipPermission?: boolean }>} */
export const TOOL_DECLARATIONS = [
  {
    name: "architect_create_design",
    description:
      "Create (or resume) an architecture design in docs/architecture/<slug>/ with its source (GitHub issue or prompt), target platforms and requirements. Returns the slug. If a design already exists for the same issue it is resumed instead of duplicated. Call this before opening the architect canvas.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short design title." },
        slug: { type: "string", description: "Optional explicit slug (lowercase letters, digits, hyphens). Derived from the title when omitted." },
        platforms: { type: "array", items: { type: "string" }, description: "Target platforms, e.g. ['azure']. Leave empty when not yet known." },
        source: SOURCE_SCHEMA,
        requirements: REQUIREMENTS_SCHEMA,
        summary: { type: "string", description: "One-paragraph problem statement." },
      },
      required: ["title"],
    },
  },
  {
    name: "architect_update_design",
    description:
      "Update design metadata: title, summary, status (draft, clarifying, designed, approved, published), platforms, requirements, research citations ([{title, url}], merged by URL) or publish info (branch, prUrl, commentUrl).",
    parameters: {
      type: "object",
      properties: {
        slug: SLUG,
        title: { type: "string" },
        summary: { type: "string" },
        status: { type: "string", enum: ["draft", "clarifying", "designed", "approved", "published"] },
        platforms: { type: "array", items: { type: "string" } },
        requirements: REQUIREMENTS_SCHEMA,
        citations: {
          type: "array",
          items: { type: "object", properties: { title: { type: "string" }, url: { type: "string" } }, required: ["title", "url"] },
        },
        source: SOURCE_SCHEMA,
        publish: { type: "object", properties: { branch: { type: "string" }, prUrl: { type: "string" }, commentUrl: { type: "string" } } },
      },
      required: ["slug"],
    },
  },
  {
    name: "architect_get_state",
    description:
      "Read a design: status, version, requirements, clarification answers, the structural diagram, edits the user made in the canvas since your last version (userEdits), enabled governance policies, the latest assessment summary and which files exist. Call it before patching and whenever the user mentions canvas changes.",
    parameters: {
      type: "object",
      properties: { slug: SLUG, includeDiagram: { type: "boolean", description: "Include the diagram JSON (default true)." } },
      required: ["slug"],
    },
    skipPermission: true,
  },
  {
    name: "architect_render_diagram",
    description:
      "Render a complete architecture diagram from structural JSON (nodes, connections, groups; no styling). The extension repairs, lays out and renders draw.io XML with official provider icons, writes architecture.drawio and model.json, shows it in the canvas and returns validation issues. Use for the first design or a deliberate rebuild; use architect_patch_diagram for changes.",
    parameters: {
      type: "object",
      properties: {
        slug: SLUG,
        diagram: DIAGRAM_SCHEMA,
        keepLayout: { type: "boolean", description: "Keep positions of nodes whose ids already exist (default false)." },
      },
      required: ["slug", "diagram"],
    },
  },
  {
    name: "architect_patch_diagram",
    description:
      "Change the current diagram with patch operations (add/remove/update node, connection or group) instead of re-rendering. Pass baseVersion = the version from architect_get_state; a mismatch means the user edited the diagram and you must re-read it. Unchanged nodes keep their positions. No-op patches are rejected.",
    parameters: {
      type: "object",
      properties: { slug: SLUG, baseVersion: { type: "integer", description: "Design version the patch is based on." }, operations: PATCH_OPERATIONS_SCHEMA },
      required: ["slug", "baseVersion", "operations"],
    },
  },
  {
    name: "architect_fix_diagram",
    description:
      "Deterministically repair the diagram (duplicate ids, invalid tiers, unknown icons, dangling or duplicate edges, clients bypassing the edge, group types) and recompute a clean layout. User-moved positions are reset.",
    parameters: { type: "object", properties: { slug: SLUG, focus: { type: "string", description: "Optional note about what looked wrong." } }, required: ["slug"] },
  },
  {
    name: "architect_assess",
    description:
      "Assess the design: schema and icon validation, generic security baseline, governance policies, pillar scores (Azure: Well-Architected Framework) and platform checks (Azure: Cloud Adoption Framework design areas, CAF naming). Writes assessment.md, updates the canvas Assessment tab and returns failures and warnings with evidence nodes and Microsoft Learn references.",
    parameters: { type: "object", properties: { slug: SLUG, focus: { type: "string", description: "Optional focus, e.g. 'security' or 'cost'." } }, required: ["slug"] },
  },
  {
    name: "architect_sequence",
    description: "Generate a Mermaid sequence diagram from the diagram's connections (entry points first, at most 10 participants) and write sequence.md.",
    parameters: { type: "object", properties: { slug: SLUG, title: { type: "string" } }, required: ["slug"] },
  },
  {
    name: "architect_list_designs",
    description: "List the architecture designs in this repository (slug, title, status, version, source issue) to resume work.",
    parameters: { type: "object", properties: {} },
    skipPermission: true,
  },
  {
    name: "architect_list_providers",
    description:
      "List provider packs (v1: azure, generic) with their frameworks, group types, research sources and curated icon ids, plus tiers, capabilities and supported node properties. Pass query (and optionally provider) to search the full icon catalog, e.g. query='private dns'.",
    parameters: {
      type: "object",
      properties: {
        provider: { type: "string", description: "Restrict an icon search to one pack, e.g. 'azure'." },
        query: { type: "string", description: "Icon search terms." },
        limit: { type: "integer", description: "Maximum icon results (default 25)." },
        curatedOnly: { type: "boolean" },
      },
    },
    skipPermission: true,
  },
];

const QUESTION_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string", description: "Stable id, e.g. 'scale'." },
    question: { type: "string" },
    type: { type: "string", enum: ["choice", "multi", "text"], description: "choice = one option, multi = several options, text = free text." },
    options: { type: "array", items: { type: "string" }, description: "2-12 options for choice and multi questions." },
    allowOther: { type: "boolean", description: "Let the user type an answer that is not in the options." },
    required: { type: "boolean", description: "Defaults to true." },
    placeholder: { type: "string" },
    help: { type: "string", description: "Why you ask; shown under the question." },
  },
  required: ["id", "question", "type"],
};

export const CANVAS_DECLARATION = {
  id: CANVAS_ID,
  displayName: "Architect",
  description:
    "Architecture workspace for a design in docs/architecture/<slug>/: editable draw.io diagram with official provider icons, clarifying-question form, assessment, design document, sequence diagram and governance policies.",
  inputSchema: {
    type: "object",
    properties: {
      slug: { type: "string", description: "Design id from architect_create_design. Omit to show the design list." },
      tab: { type: "string", enum: TABS },
    },
  },
  actions: [
    {
      name: "ask_questions",
      description:
        "Show 2-5 clarifying questions as a form in the canvas (choice, multi-choice or free text). Returns immediately: end your turn after calling it. The answers arrive later as a user message starting with [Canvas].",
      inputSchema: {
        type: "object",
        properties: {
          slug: SLUG,
          intro: { type: "string", description: "One sentence explaining why you ask." },
          questions: { type: "array", minItems: 1, maxItems: 6, items: QUESTION_SCHEMA },
        },
        required: ["slug", "questions"],
      },
    },
    {
      name: "show",
      description: "Switch the canvas to a design and/or tab (diagram, questions, assessment, design, sequence, policies).",
      inputSchema: { type: "object", properties: { slug: SLUG, tab: { type: "string", enum: TABS } } },
    },
    {
      name: "highlight_nodes",
      description:
        "Highlight nodes in the diagram (for example the evidence nodes of a finding) with an optional message banner. Pass slug to show another design first (default: the design shown).",
      inputSchema: {
        type: "object",
        properties: { slug: SLUG, nodeIds: { type: "array", items: { type: "string" } }, message: { type: "string" } },
        required: ["nodeIds"],
      },
    },
    {
      name: "get_selection",
      description: "Return the nodes, connections and groups the user currently has selected in the diagram editor.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "export",
      description:
        "Export a design's current diagram (latest version, no highlight) through the draw.io editor and write it next to the design: png (architecture.png), svg (architecture.svg) or xmlsvg (architecture.drawio.svg, an editable SVG that renders on GitHub). Pass slug to name the design explicitly (default: the design shown); the canvas switches to it first. Fails if the design changes during the export. Returns the file path.",
      inputSchema: {
        type: "object",
        properties: { slug: SLUG, format: { type: "string", enum: ["png", "svg", "xmlsvg"] } },
        required: ["format"],
      },
    },
  ],
};

export function buildManifest() {
  return {
    version: 1,
    initialization: "module",
    canvases: [CANVAS_DECLARATION],
    tools: TOOL_DECLARATIONS,
  };
}
