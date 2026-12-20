// @ts-check
// Deterministic validation and pillar assessment.
// Validation is ported from archiverge (MIT, https://github.com/hosseinzahed/archiverge)
// src/main/tools/architectureValidation.ts; the pillar model generalizes archiverge's evaluateWaf
// (architectureAssessment.ts). The core reasons only about capabilities and the registry; provider
// packs contribute platform rules (validate) and framework pillar checks (pillarChecks).
import { exposedDataStores } from "./capabilities.mjs";
import { VALID_TIERS, TIERS } from "./model.mjs";
import { isObject, normalizeText, str } from "./util.mjs";

/**
 * @typedef {import("./model.mjs").Diagram} Diagram
 * @typedef {import("./model.mjs").DiagramNode} DiagramNode
 * @typedef {import("../providers/registry.mjs").Registry} Registry
 * @typedef {import("../providers/registry.mjs").Finding} Finding
 * @typedef {import("../providers/registry.mjs").PillarCheck} PillarCheck
 *
 * @typedef {Object} Policy
 * @property {string} [id]
 * @property {string} [category]
 * @property {string} rule
 * @property {boolean} [enabled]
 * @property {{ forbid?: string[], require?: string[] }} [check]
 *
 * @typedef {Object} PillarScore
 * @property {string} id
 * @property {string} name
 * @property {number | null} score  0–5, null when no check applies.
 * @property {number} satisfied
 * @property {number} total
 * @property {PillarCheck[]} checks
 *
 * @typedef {Object} FrameworkScore
 * @property {string} framework
 * @property {string} name
 * @property {string} [url]
 * @property {PillarScore[]} pillars
 *
 * @typedef {Object} Assessment
 * @property {"pass" | "warn" | "fail"} status
 * @property {{ pass: number, warn: number, fail: number, info: number }} counts
 * @property {Finding[]} findings
 * @property {FrameworkScore[]} pillars
 * @property {string[]} packs
 * @property {string} markdown
 */

export const PILLARS = [
  { id: "reliability", name: "Reliability" },
  { id: "security", name: "Security" },
  { id: "cost", name: "Cost Optimization" },
  { id: "operations", name: "Operational Excellence" },
  { id: "performance", name: "Performance Efficiency" },
];

const MAX_RECOMMENDED_NODES = 25;
const CATEGORY_ORDER = ["Diagram schema", "Icon/service mapping", "Security baseline", "Governance policies"];

/**
 * @param {Finding["status"]} status
 * @param {string} category
 * @param {string} message
 * @param {string} recommendation
 * @param {Partial<Finding>} [extra]
 * @returns {Finding}
 */
function finding(status, category, message, recommendation, extra = {}) {
  const id = extra.id ?? `${normalizeText(category).replace(/ /g, "-")}-${normalizeText(message).replace(/ /g, "-").slice(0, 40)}`;
  return { id, status, category, message, recommendation, ...extra };
}

/**
 * @param {Registry | null | undefined} registry
 * @param {DiagramNode} node
 */
function capabilitiesOf(registry, node) {
  return registry?.capabilitiesOf(node) ?? new Set();
}

/**
 * Drop malformed nodes, connections and groups (already reported by the schema checks) so pack
 * rules and pillar checks can traverse the diagram safely.
 * @param {Record<string, any>} diagram
 * @returns {Diagram}
 */
function sanitizeDiagram(diagram) {
  const nodes = (Array.isArray(diagram.nodes) ? diagram.nodes : []).filter((n) => isObject(n) && str(n.id));
  const ids = new Set(nodes.map((n) => str(n.id)));
  const connections = (Array.isArray(diagram.connections) ? diagram.connections : []).filter(
    (c) => isObject(c) && ids.has(str(c.from)) && ids.has(str(c.to)),
  );
  const groups = (Array.isArray(diagram.groups) ? diagram.groups : [])
    .filter((g) => isObject(g) && Array.isArray(g.children))
    .map((g) => ({ ...g, id: str(g.id), label: str(g.label), children: g.children.filter((/** @type {unknown} */ c) => typeof c === "string") }));
  return /** @type {Diagram} */ ({ ...diagram, nodes, connections, groups });
}

/**
 * Validate structure, icon mapping, the generic security baseline, governance policies and the
 * rules of every active provider pack.
 * @param {unknown} diagram
 * @param {{ registry?: Registry, policies?: Policy[], platforms?: string[] }} [options]
 * @returns {{ status: "pass" | "warn" | "fail", counts: Assessment["counts"], findings: Finding[] }}
 */
export function validateArchitecture(diagram, options = {}) {
  const { registry, policies = [], platforms = [] } = options;
  /** @type {Finding[]} */
  const findings = [];
  if (!isObject(diagram)) {
    findings.push(finding("fail", "Diagram schema", "No diagram is available.", "Render a diagram first.", { id: "schema-no-diagram" }));
    return summarize(findings);
  }
  const nodes = Array.isArray(diagram.nodes) ? diagram.nodes : null;
  findings.push(
    str(diagram.title)
      ? finding("pass", "Diagram schema", "Diagram has a title.", "No action required.", { id: "schema-title" })
      : finding("warn", "Diagram schema", "Diagram title is missing.", "Add a concise title.", { id: "schema-title" }),
  );
  if (!nodes || nodes.length === 0) {
    findings.push(finding("fail", "Diagram schema", "Diagram has no nodes.", "Add architecture nodes.", { id: "schema-nodes" }));
    return summarize(findings);
  }

  /** @type {string[]} */
  const nodeIds = [];
  const seen = new Set();
  const duplicates = new Set();
  /** @type {string[]} */
  const badTiers = [];
  nodes.forEach((node, index) => {
    if (!isObject(node)) {
      findings.push(finding("fail", "Diagram schema", `Node at index ${index} is not an object.`, "Repair the diagram data.", { id: `schema-node-${index}` }));
      return;
    }
    const id = str(node.id);
    if (!id) findings.push(finding("fail", "Diagram schema", `Node at index ${index} is missing an id.`, "Add a unique id.", { id: `schema-node-id-${index}` }));
    else {
      nodeIds.push(id);
      if (seen.has(id)) duplicates.add(id);
      seen.add(id);
    }
    if (!str(node.label)) findings.push(finding("fail", "Diagram schema", `Node ${id || index} is missing a label.`, "Add a label.", { id: `schema-node-label-${index}` }));
    if (!VALID_TIERS.has(str(node.tier))) badTiers.push(`${id || index} (${str(node.tier) || "missing"})`);
  });
  if (badTiers.length > 0) {
    findings.push(
      finding("fail", "Diagram schema", `Nodes have missing or invalid tiers: ${badTiers.join(", ")}.`, `Use one of: ${TIERS.join(", ")}.`, { id: "schema-tiers" }),
    );
  }
  findings.push(
    duplicates.size > 0
      ? finding("fail", "Diagram schema", `Duplicate node ids: ${[...duplicates].sort().join(", ")}.`, "Make every node id unique.", { id: "schema-ids" })
      : finding("pass", "Diagram schema", "Node ids are unique.", "No action required.", { id: "schema-ids" }),
  );
  if (nodes.length > MAX_RECOMMENDED_NODES) {
    findings.push(
      finding("warn", "Diagram schema", `Diagram has ${nodes.length} nodes.`, `Keep diagrams at ${MAX_RECOMMENDED_NODES} nodes or fewer; split detail into a second diagram.`, {
        id: "schema-size",
      }),
    );
  }

  const idSet = new Set(nodeIds);
  const connections = Array.isArray(diagram.connections) ? diagram.connections : null;
  if (!connections) {
    findings.push(finding("fail", "Diagram schema", "Connections must be an array.", "Repair the diagram data.", { id: "schema-connections" }));
  } else {
    const bad = connections
      .map((c, i) => (isObject(c) && idSet.has(str(c.from)) && idSet.has(str(c.to)) ? null : `#${i} ${str(c?.from) || "?"} -> ${str(c?.to) || "?"}`))
      .filter(Boolean);
    findings.push(
      bad.length > 0
        ? finding("fail", "Diagram schema", `Connections reference missing nodes: ${bad.join(", ")}.`, "Point both endpoints at existing node ids.", { id: "schema-connections" })
        : finding("pass", "Diagram schema", "Connection endpoints are valid.", "No action required.", { id: "schema-connections" }),
    );
  }
  validateGroups(diagram.groups, idSet, registry, findings);

  /** @type {DiagramNode[]} */
  const validNodes = nodes.filter((n) => isObject(n) && str(n.id));
  if (registry) validateIcons(validNodes, registry, findings);
  validateBaseline(validNodes, registry, findings);
  validatePolicies(validNodes, policies, findings);

  if (registry) {
    const typed = sanitizeDiagram(diagram);
    for (const pack of registry.activePacks(typed, platforms)) {
      for (const f of pack.validate?.(typed, { registry, policies, platforms }) ?? []) findings.push(f);
    }
  }
  return summarize(findings);
}

/**
 * @param {unknown} groups
 * @param {Set<string>} idSet
 * @param {Registry | undefined} registry
 * @param {Finding[]} findings
 */
function validateGroups(groups, idSet, registry, findings) {
  if (!groups) return;
  if (!Array.isArray(groups)) {
    findings.push(finding("fail", "Diagram schema", "Groups must be an array.", "Repair the diagram data.", { id: "schema-groups" }));
    return;
  }
  const grouped = new Set();
  const dupes = new Set();
  /** @type {string[]} */
  const bad = [];
  /** @type {string[]} */
  const unknownTypes = [];
  for (const group of groups) {
    if (!isObject(group)) continue;
    const gid = str(group.id || group.label) || "group";
    if (!Array.isArray(group.children)) {
      bad.push(`${gid}: children is not an array`);
      continue;
    }
    for (const child of group.children) {
      if (!idSet.has(str(child))) bad.push(`${gid}: ${child}`);
      if (grouped.has(child)) dupes.add(child);
      grouped.add(child);
    }
    if (registry && group.type && !registry.groupType(str(group.type))) unknownTypes.push(`${gid} (${group.type})`);
  }
  if (bad.length > 0) findings.push(finding("fail", "Diagram schema", `Groups reference missing nodes: ${bad.join(", ")}.`, "Keep group children aligned with node ids.", { id: "schema-group-children" }));
  if (dupes.size > 0) findings.push(finding("warn", "Diagram schema", `Nodes appear in multiple groups: ${[...dupes].sort().join(", ")}.`, "Place each node in at most one group.", { id: "schema-group-dupes" }));
  if (unknownTypes.length > 0) {
    findings.push(
      finding("warn", "Diagram schema", `Groups use unknown types: ${unknownTypes.join(", ")}.`, "Use a group type listed by architect_list_providers.", { id: "schema-group-types" }),
    );
  }
  if (bad.length === 0 && dupes.size === 0 && unknownTypes.length === 0) {
    findings.push(finding("pass", "Diagram schema", "Group references are valid.", "No action required.", { id: "schema-group-children" }));
  }
}

/**
 * @param {DiagramNode[]} nodes
 * @param {Registry} registry
 * @param {Finding[]} findings
 */
function validateIcons(nodes, registry, findings) {
  /** @type {string[]} */
  const unknownIcons = [];
  /** @type {string[]} */
  const missingIcons = [];
  /** @type {string[]} */
  const badUrls = [];
  /** @type {string[]} */
  const unknownProviders = [];
  for (const node of nodes) {
    const label = node.label || node.id;
    if (node.provider && !registry.get(node.provider)) unknownProviders.push(`${label} (${node.provider})`);
    if (node.iconId && !registry.findIcon(node.provider, node.iconId)) unknownIcons.push(`${label}: ${node.iconId}`);
    if (node.iconUrl && !registry.isAllowedLibraryUrl(node.iconUrl)) badUrls.push(label);
    const owner = node.service ? registry.packs.find((p) => p.matchesService?.(/** @type {string} */ (node.service))) : undefined;
    if (owner && !node.iconId && !node.iconUrl && !registry.findService(node.service)?.service.iconId) missingIcons.push(`${label} (${owner.id})`);
  }
  if (unknownIcons.length > 0) {
    findings.push(
      finding("fail", "Icon/service mapping", `Unknown icon ids: ${unknownIcons.join(", ")}.`, "Use exact icon ids from architect_list_providers.", { id: "icons-unknown" }),
    );
  }
  if (badUrls.length > 0) {
    findings.push(
      finding("fail", "Icon/service mapping", `Icon URLs outside the draw.io shape libraries: ${badUrls.join(", ")}.`, "Only use img/lib/... URLs returned by the draw.io MCP search_shapes tool.", {
        id: "icons-url",
      }),
    );
  }
  if (missingIcons.length > 0) {
    findings.push(
      finding("warn", "Icon/service mapping", `Platform services without an icon: ${missingIcons.join(", ")}.`, "Set provider and iconId so the official icon renders.", { id: "icons-missing" }),
    );
  }
  if (unknownProviders.length > 0) {
    findings.push(
      finding("warn", "Icon/service mapping", `Unknown providers: ${unknownProviders.join(", ")}.`, "Use a provider pack id from architect_list_providers, or omit provider.", { id: "icons-provider" }),
    );
  }
  if (unknownIcons.length + badUrls.length + missingIcons.length + unknownProviders.length === 0) {
    findings.push(finding("pass", "Icon/service mapping", "Icon mapping is valid.", "No action required.", { id: "icons-valid" }));
  }
}

/**
 * Generic security and operations baseline, expressed in capabilities.
 * @param {DiagramNode[]} nodes
 * @param {Registry | undefined} registry
 * @param {Finding[]} findings
 */
function validateBaseline(nodes, registry, findings) {
  const caps = nodes.map((n) => ({ node: n, caps: capabilitiesOf(registry, n) }));
  const has = (/** @type {string} */ cap) => caps.filter((c) => c.caps.has(cap)).map((c) => c.node.id);
  const tier = (/** @type {DiagramNode} */ n) => n.tier || registry?.inferTier(n) || "";
  const hasData = caps.some((c) => c.caps.has("data-store")) || nodes.some((n) => ["data", "storage"].includes(tier(n)));
  const hasPublic = nodes.some((n) => tier(n) === "client") || has("entry-point").length > 0;
  /** @type {Array<[string, string, boolean, string, string]>} */
  const checks = [
    ["identity", "Identity", true, "No identity or authentication component is shown.", "Add an identity provider and workload identities."],
    ["secrets", "Secrets management", true, "No secrets or key management component is shown.", "Add a managed secrets store (vault or KMS)."],
    ["observability", "Observability", true, "No monitoring or logging component is shown.", "Add monitoring, logging, tracing and alerting."],
    ["backup", "Backup", hasData, "Data stores have no backup or recovery signal.", "Document backup, restore and disaster recovery controls."],
    ["ingress-protection", "Ingress protection", hasPublic, "Public ingress has no WAF, firewall or DDoS protection.", "Protect public endpoints with a WAF or firewall."],
    ["ci-cd", "Source control and CI/CD", true, "No source control or CI/CD component is shown.", "Add the source repository and deployment pipeline."],
  ];
  for (const [cap, name, applies, message, recommendation] of checks) {
    if (!applies) continue;
    const evidence = cap === "backup" ? [...has("backup"), ...has("disaster-recovery")] : has(cap);
    findings.push(
      evidence.length > 0
        ? finding("pass", "Security baseline", `${name} check passed.`, "No action required.", { id: `baseline-${cap}`, nodes: evidence })
        : finding("warn", "Security baseline", message, recommendation, { id: `baseline-${cap}` }),
    );
  }
}

/**
 * @param {DiagramNode[]} nodes
 * @param {Policy[]} policies
 * @param {Finding[]} findings
 */
function validatePolicies(nodes, policies, findings) {
  const enabled = policies.filter((p) => isObject(p) && str(p.rule) && p.enabled !== false);
  if (enabled.length === 0) {
    findings.push(finding("pass", "Governance policies", "No governance policies are defined.", "No action required.", { id: "policy-none" }));
    return;
  }
  const textOf = (/** @type {DiagramNode} */ n) => ` ${normalizeText(`${n.iconId ?? ""} ${n.service ?? ""} ${n.label ?? ""}`)} `;
  const matches = (/** @type {DiagramNode} */ n, /** @type {string} */ term) => textOf(n).includes(` ${normalizeText(term)} `);
  enabled.forEach((policy, index) => {
    const category = str(policy.category) || "governance";
    const id = `policy-${str(policy.id) || index}`;
    const forbid = (policy.check?.forbid ?? []).filter(Boolean);
    const require = (policy.check?.require ?? []).filter(Boolean);
    if (forbid.length === 0 && require.length === 0) {
      findings.push(
        finding("info", "Governance policies", `[${category}] ${policy.rule}`, "Confirm the design satisfies this policy and explain how in the design document.", { id }),
      );
      return;
    }
    const violators = nodes.filter((n) => forbid.some((t) => matches(n, t)));
    const missing = require.filter((t) => !nodes.some((n) => matches(n, t)));
    if (violators.length > 0 || missing.length > 0) {
      const parts = [];
      if (violators.length > 0) parts.push(`forbidden components: ${violators.map((n) => n.label).join(", ")}`);
      if (missing.length > 0) parts.push(`missing required: ${missing.join(", ")}`);
      findings.push(
        finding("fail", "Governance policies", `[${category}] ${policy.rule} — ${parts.join("; ")}.`, "Change the design to satisfy the policy.", {
          id,
          nodes: violators.map((n) => n.id),
        }),
      );
    } else {
      findings.push(finding("pass", "Governance policies", `[${category}] ${policy.rule}`, "No action required.", { id }));
    }
  });
}

/** @param {Finding[]} findings */
function summarize(findings) {
  const counts = { pass: 0, warn: 0, fail: 0, info: 0 };
  for (const f of findings) counts[f.status] += 1;
  /** @type {"pass" | "warn" | "fail"} */
  const status = counts.fail > 0 ? "fail" : counts.warn > 0 ? "warn" : "pass";
  return { status, counts, findings };
}

/**
 * Provider-neutral pillar checks over capabilities, used when no provider pack contributes a
 * framework for the design (for example AWS or GCP until their packs exist).
 * @param {Diagram} diagram
 * @param {Registry | undefined} registry
 * @returns {PillarCheck[]}
 */
export function genericPillarChecks(diagram, registry) {
  const nodes = diagram.nodes ?? [];
  const caps = new Map(nodes.map((n) => [n.id, capabilitiesOf(registry, n)]));
  const withCap = (/** @type {string} */ cap) => nodes.filter((n) => caps.get(n.id)?.has(cap)).map((n) => n.id);
  const tier = (/** @type {DiagramNode} */ n) => n.tier || registry?.inferTier(n) || "";
  const compute = nodes.filter((n) => tier(n) === "compute").map((n) => n.id);
  const data = nodes.filter((n) => caps.get(n.id)?.has("data-store") || ["data", "storage"].includes(tier(n))).map((n) => n.id);
  /** @type {PillarCheck[]} */
  const checks = [];
  /**
   * @param {string} id
   * @param {string} pillar
   * @param {string} title
   * @param {string[]} evidence
   * @param {string[]} fallback
   * @param {string} recommendation
   */
  const add = (id, pillar, title, evidence, fallback, recommendation) =>
    checks.push({ id, pillar, title, satisfied: evidence.length > 0, nodes: evidence.length > 0 ? evidence : fallback, recommendation, source: "generic" });
  if (compute.length > 0) add("gen-rel-load-balancing", "reliability", "Traffic is distributed across instances", withCap("load-balancing"), compute, "Add a load balancer or gateway with health checks.");
  if (compute.length >= 2) add("gen-rel-decoupling", "reliability", "Components are decoupled with messaging", withCap("messaging"), compute, "Decouple bursty work with a queue or event stream.");
  if (data.length > 0) add("gen-rel-backup", "reliability", "Data has backup and recovery", [...withCap("backup"), ...withCap("disaster-recovery")], data, "Add backups or replication and define RTO/RPO.");
  add("gen-sec-identity", "security", "Users authenticate with an identity provider", withCap("identity"), [], "Add an identity provider.");
  add("gen-sec-secrets", "security", "Secrets are kept in a managed store", withCap("secrets"), [], "Add a secrets manager or vault.");
  if (nodes.some((n) => tier(n) === "client")) add("gen-sec-edge", "security", "Public ingress is protected", withCap("ingress-protection"), withCap("entry-point"), "Add a WAF or firewall at the edge.");
  if (data.length > 0) {
    const dataNodes = nodes.filter((n) => data.includes(n.id));
    const exposed = exposedDataStores(diagram, dataNodes, (id) => caps.get(id), (g) => registry?.isNetworkGroup(g) ?? false).map((n) => n.id);
    checks.push({
      id: "gen-sec-network",
      pillar: "security",
      title: "Data stores are on private networks",
      satisfied: exposed.length === 0,
      nodes: exposed.length > 0 ? exposed : data,
      recommendation: "Keep data stores off the public internet: disable public access or reach them over private networking (private endpoint, VPC, VNet).",
      source: "generic",
    });
  }
  if (compute.length > 0) add("gen-cost-elastic", "cost", "Compute scales with demand", [...withCap("serverless"), ...withCap("autoscale")], compute, "Prefer serverless or autoscaling compute.");
  add("gen-cost-visibility", "cost", "Budgets and cost alerts exist", withCap("cost-management"), [], "Set budgets and cost alerts.");
  add("gen-ops-monitoring", "operations", "Telemetry is collected centrally", withCap("observability"), [], "Add monitoring, logging and tracing.");
  add("gen-ops-cicd", "operations", "Deployments are automated", withCap("ci-cd"), [], "Deploy through CI/CD from source control.");
  if (compute.length > 0) add("gen-perf-scale", "performance", "Compute scales out automatically", [...withCap("autoscale"), ...withCap("serverless")], compute, "Use an autoscaling platform.");
  if (data.length > 0) add("gen-perf-caching", "performance", "Hot data is cached", withCap("caching"), data, "Add a cache or CDN for hot reads and static content.");
  return checks;
}

/**
 * @param {PillarCheck[]} checks
 * @returns {PillarScore[]}
 */
function scorePillars(checks) {
  return PILLARS.map((pillar) => {
    const list = checks.filter((c) => c.pillar === pillar.id);
    const satisfied = list.filter((c) => c.satisfied).length;
    return { ...pillar, score: list.length === 0 ? null : Math.round((satisfied / list.length) * 5), satisfied, total: list.length, checks: list };
  });
}

/**
 * Full assessment: validation findings + pillar scores per framework + markdown report.
 * @param {Diagram | null | undefined} diagram
 * @param {{ registry?: Registry, policies?: Policy[], platforms?: string[], title?: string, version?: number, focus?: string | null }} [options]
 * @returns {Assessment}
 */
export function assessArchitecture(diagram, options = {}) {
  const { registry, policies = [], platforms = [] } = options;
  const validation = validateArchitecture(diagram, { registry, policies, platforms });
  /** @type {FrameworkScore[]} */
  const frameworks = [];
  const findings = [...validation.findings];
  /** @type {string[]} */
  const packIds = [];
  if (diagram && Array.isArray(diagram.nodes) && diagram.nodes.length > 0) {
    diagram = sanitizeDiagram(diagram);
    const packs = registry ? registry.activePacks(diagram, platforms) : [];
    for (const pack of packs) {
      packIds.push(pack.id);
      const checks = pack.pillarChecks?.(diagram, { registry: /** @type {Registry} */ (registry), policies, platforms }) ?? [];
      if (checks.length === 0) continue;
      const fw = pack.frameworks.find((f) => f.id === "waf") ?? pack.frameworks[0];
      frameworks.push({ framework: `${pack.id}:${fw?.id ?? "pillars"}`, name: fw?.name ?? `${pack.displayName} pillars`, url: fw?.url, pillars: scorePillars(checks) });
    }
    if (frameworks.length === 0) {
      frameworks.push({ framework: "generic", name: "Generic pillar model (no provider pack for this platform)", pillars: scorePillars(genericPillarChecks(diagram, registry)) });
    }
    for (const fw of frameworks) {
      for (const pillar of fw.pillars) {
        for (const check of pillar.checks) {
          findings.push(
            finding(check.satisfied ? "pass" : "warn", `${fw.name}: ${pillar.name}`, check.title, check.satisfied ? "No action required." : check.recommendation, {
              id: check.id,
              pillar: pillar.id,
              framework: fw.framework,
              source: check.source,
              ...(check.nodes?.length ? { nodes: check.nodes } : {}),
              ...(check.reference ? { reference: check.reference } : {}),
            }),
          );
        }
      }
    }
  }
  const summary = summarize(findings);
  /** @type {Assessment} */
  const result = { ...summary, pillars: frameworks, packs: packIds, markdown: "" };
  result.markdown = formatAssessmentMarkdown(result, { title: options.title ?? (diagram ? str(diagram.title) : ""), version: options.version, focus: options.focus });
  return result;
}

/** @param {number | null} score */
export function stars(score) {
  if (score == null) return "n/a";
  return `${"★".repeat(score)}${"☆".repeat(5 - score)} (${score}/5)`;
}

/**
 * @param {Assessment} assessment
 * @param {{ title?: string, version?: number, focus?: string | null }} [meta]
 */
export function formatAssessmentMarkdown(assessment, meta = {}) {
  const { counts } = assessment;
  const lines = [`# Architecture assessment${meta.title ? `: ${meta.title}` : ""}`, ""];
  lines.push(
    `_Generated by architect-copilot${meta.version ? ` from diagram version ${meta.version}` : ""}. Deterministic heuristics over the diagram; the design document adds the cited reasoning._`,
    "",
    `**Overall:** ${assessment.status.toUpperCase()} (${counts.pass} pass, ${counts.warn} warn, ${counts.fail} fail, ${counts.info} info)`,
    "",
  );
  if (meta.focus?.trim()) lines.push("## Requested focus", "", meta.focus.trim(), "");
  for (const fw of assessment.pillars) {
    lines.push(`## ${fw.name}`, "");
    if (fw.url) lines.push(`Reference: ${fw.url}`, "");
    lines.push("| Pillar | Score | Checks met | Gaps |", "|---|---|---|---|");
    for (const p of fw.pillars) {
      const gaps = p.checks.filter((c) => !c.satisfied).map((c) => c.title).join("; ") || "-";
      lines.push(`| ${p.name} | ${stars(p.score)} | ${p.satisfied}/${p.total} | ${gaps.replace(/\|/g, "/")} |`);
    }
    lines.push("");
  }
  /** @param {string} category */
  const rank = (category) => {
    const base = CATEGORY_ORDER.indexOf(category);
    if (base !== -1) return base;
    const pillar = assessment.findings.find((f) => f.category === category && f.pillar)?.pillar;
    const pi = PILLARS.findIndex((p) => p.id === pillar);
    return pi !== -1 ? 10 + pi : 50;
  };
  const categories = [...new Set(assessment.findings.map((f) => f.category))];
  categories.sort((a, b) => rank(a) - rank(b) || categories.indexOf(a) - categories.indexOf(b));
  lines.push("## Findings", "");
  for (const category of categories) {
    lines.push(`### ${category}`, "");
    for (const f of assessment.findings.filter((x) => x.category === category)) {
      const ref = f.reference ? ` ([reference](${f.reference}))` : "";
      const nodes = f.nodes?.length ? ` Nodes: ${f.nodes.map((n) => `\`${n}\``).join(", ")}.` : "";
      const rec = f.status === "pass" ? "" : ` _Recommendation:_ ${f.recommendation}`;
      const message = /[.!?)]$/.test(f.message) ? f.message : `${f.message}.`;
      lines.push(`- **${f.status.toUpperCase()}** ${message}${rec}${ref}${nodes}`);
    }
    lines.push("");
  }
  const failing = assessment.findings.filter((f) => f.status === "fail");
  lines.push("## Required fixes before deployment", "");
  if (failing.length > 0) for (const f of failing) lines.push(`- ${f.message} ${f.recommendation}`);
  else lines.push("- No blocking failures. Review the warnings above.");
  return `${lines.join("\n").trim()}\n`;
}
