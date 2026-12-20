// @ts-check
// Azure pack rules: Azure Well-Architected Framework (WAF) pillar checks and Cloud Adoption
// Framework (CAF) landing-zone design-area checks. All checks are deterministic heuristics over the
// structural diagram (services, capabilities, groups and node properties). They produce evidence
// (node ids) and Microsoft Learn references; the agent adds the cited narrative.
import { exposedDataStores } from "../../core/capabilities.mjs";
import { isAffirmative, normalizeText } from "../../core/util.mjs";
import { CAF_ABBREVIATIONS, STORAGE_ICON_IDS } from "./services.mjs";

const LEARN = "https://learn.microsoft.com";

export const WAF_REFERENCES = {
  overview: `${LEARN}/azure/well-architected/`,
  reliability: `${LEARN}/azure/well-architected/reliability/`,
  security: `${LEARN}/azure/well-architected/security/`,
  cost: `${LEARN}/azure/well-architected/cost-optimization/`,
  operations: `${LEARN}/azure/well-architected/operational-excellence/`,
  performance: `${LEARN}/azure/well-architected/performance-efficiency/`,
};

export const CAF_REFERENCES = {
  overview: `${LEARN}/azure/cloud-adoption-framework/ready/landing-zone/design-areas`,
  identity: `${LEARN}/azure/cloud-adoption-framework/ready/landing-zone/design-area/identity-access`,
  network: `${LEARN}/azure/cloud-adoption-framework/ready/landing-zone/design-area/network-topology-and-connectivity`,
  resourceOrg: `${LEARN}/azure/cloud-adoption-framework/ready/landing-zone/design-area/resource-org`,
  naming: `${LEARN}/azure/cloud-adoption-framework/ready/azure-best-practices/resource-abbreviations`,
  governance: `${LEARN}/azure/cloud-adoption-framework/ready/landing-zone/design-area/governance`,
  management: `${LEARN}/azure/cloud-adoption-framework/ready/landing-zone/design-area/management`,
  security: `${LEARN}/azure/cloud-adoption-framework/ready/landing-zone/design-area/security`,
  bcdr: `${LEARN}/azure/cloud-adoption-framework/ready/landing-zone/design-area/management-business-continuity-disaster-recovery`,
  automation: `${LEARN}/azure/cloud-adoption-framework/ready/landing-zone/design-area/platform-automation-devops`,
};

const DOCS = {
  zones: `${LEARN}/azure/reliability/availability-zones-overview`,
  managedIdentity: `${LEARN}/entra/identity/managed-identities-azure-resources/overview`,
  keyVault: `${LEARN}/azure/key-vault/general/overview`,
  waf: `${LEARN}/azure/web-application-firewall/overview`,
  privateEndpoint: `${LEARN}/azure/private-link/private-endpoint-overview`,
  defender: `${LEARN}/azure/defender-for-cloud/defender-for-cloud-introduction`,
  monitor: `${LEARN}/azure/azure-monitor/overview`,
  autoscale: `${LEARN}/azure/azure-monitor/autoscale/autoscale-overview`,
  costManagement: `${LEARN}/azure/cost-management-billing/costs/overview-cost-management`,
  redis: `${LEARN}/azure/azure-cache-for-redis/cache-overview`,
  backup: `${LEARN}/azure/backup/backup-overview`,
  policy: `${LEARN}/azure/governance/policy/overview`,
  entra: `${LEARN}/entra/fundamentals/whatis`,
};

const ORGANIZATION_GROUP_TYPES = new Set(["management-group", "subscription", "resource-group", "landing-zone"]);
/**
 * Data services deployed into the workload's virtual network (VNet injection or VMs): placing them in
 * a VNet group is evidence of private networking. Other (PaaS) data services keep a public endpoint
 * until publicNetworkAccess is disabled, even with a private endpoint.
 */
const VNET_INJECTED_DATA_ICON_IDS = new Set(["sql-managed-instance", "sql-vm", "managed-cassandra", "netapp-files"]);
/** properties.identity values that name a managed identity (normalized). */
const MANAGED_IDENTITY_VALUE = /\b(system ?assigned|user ?assigned|managed( identity)?|workload identity|msi)\b/;
const REDUNDANCY_KEYS = ["zones", "zone", "availabilityZones", "redundancy", "zoneRedundant", "replication", "geoReplication"];

/**
 * @typedef {import("../../core/model.mjs").Diagram} Diagram
 * @typedef {import("../../core/model.mjs").DiagramNode} DiagramNode
 * @typedef {import("../registry.mjs").Registry} Registry
 * @typedef {import("../registry.mjs").Finding} Finding
 * @typedef {import("../registry.mjs").PillarCheck} PillarCheck
 * @typedef {{ registry: Registry, policies?: Array<{ rule?: string, enabled?: boolean }> }} RuleContext
 */

/**
 * @param {Diagram} diagram
 * @param {Registry} registry
 */
function analyze(diagram, registry) {
  const nodes = diagram.nodes ?? [];
  const caps = new Map(nodes.map((n) => [n.id, registry.capabilitiesOf(n)]));
  const tierOf = (/** @type {DiagramNode} */ n) => n.tier || registry.inferTier(n) || "";
  const azure = nodes.filter((n) => registry.platformsOf(n).has("azure"));
  /** @param {string} cap */
  const withCap = (cap) => nodes.filter((n) => caps.get(n.id)?.has(cap));
  /** @param {string} cap */
  const has = (cap) => withCap(cap).length > 0;
  const compute = azure.filter((n) => tierOf(n) === "compute");
  const dataStores = azure.filter((n) => caps.get(n.id)?.has("data-store") || ["data", "storage"].includes(tierOf(n)));
  const clients = nodes.filter((n) => tierOf(n) === "client");
  const groups = diagram.groups ?? [];
  const networkGroups = groups.filter((g) => registry.isNetworkGroup(g));
  const inNetworkGroup = new Set(networkGroups.flatMap((g) => g.children));
  /**
   * The node declares the control as present; "disabled", "none", "false" and similar do not count.
   * @param {DiagramNode} n @param {string[]} keys
   */
  const declares = (n, keys) => keys.some((k) => isAffirmative(n.properties?.[k]));
  /**
   * The node records a value (any value) for one of the keys, e.g. a SKU.
   * @param {DiagramNode} n @param {string[]} keys
   */
  const records = (n, keys) => keys.some((k) => String(n.properties?.[k] ?? "").trim() !== "");
  const regions = new Set(nodes.map((n) => n.properties?.region).filter(Boolean));
  /** @type {Map<string, Set<string>>} */
  const neighbors = new Map(nodes.map((n) => [n.id, new Set()]));
  for (const c of diagram.connections ?? []) {
    neighbors.get(c.from)?.add(c.to);
    neighbors.get(c.to)?.add(c.from);
  }
  /** @param {DiagramNode} n @param {string} cap */
  const connectedTo = (n, cap) => [...(neighbors.get(n.id) ?? [])].some((id) => caps.get(id)?.has(cap));
  return { nodes, azure, caps, withCap, has, compute, dataStores, clients, groups, networkGroups, inNetworkGroup, declares, records, regions, tierOf, connectedTo };
}

/** @param {DiagramNode[]} nodes */
const ids = (nodes) => nodes.map((n) => n.id);

/**
 * Azure WAF pillar checks. Only checks that apply to the design are returned.
 * @param {Diagram} diagram
 * @param {RuleContext} ctx
 * @returns {PillarCheck[]}
 */
export function azurePillarChecks(diagram, ctx) {
  const a = analyze(diagram, ctx.registry);
  if (a.azure.length === 0) return [];
  /** @type {PillarCheck[]} */
  const checks = [];
  /** @param {Omit<PillarCheck, "source">} check */
  const add = (check) => checks.push({ source: "azure", ...check });

  // Reliability
  const stateful = a.dataStores.length > 0 ? a.dataStores : a.compute;
  if (stateful.length > 0) {
    const missing = stateful.filter((n) => !a.declares(n, REDUNDANCY_KEYS));
    add({
      id: "waf-rel-redundancy",
      pillar: "reliability",
      title: "Zone or region redundancy is declared for stateful and compute services",
      satisfied: missing.length === 0 || a.regions.size >= 2,
      nodes: missing.length > 0 && a.regions.size < 2 ? ids(missing) : ids(stateful),
      recommendation:
        "Use zone-redundant SKUs (or a multi-region deployment) for compute and data services and record the choice in node properties (zones, redundancy, region).",
      reference: DOCS.zones,
    });
  }
  if (a.compute.length > 0) {
    const lb = a.withCap("load-balancing");
    add({
      id: "waf-rel-load-balancing",
      pillar: "reliability",
      title: "Traffic is distributed across healthy instances",
      satisfied: lb.length > 0,
      nodes: ids(lb.length > 0 ? lb : a.compute),
      recommendation: "Front compute with a load balancer, Application Gateway or Azure Front Door with health probes.",
      reference: WAF_REFERENCES.reliability,
    });
  }
  if (a.compute.length >= 2) {
    const msg = a.withCap("messaging");
    add({
      id: "waf-rel-decoupling",
      pillar: "reliability",
      title: "Components are decoupled with asynchronous messaging",
      satisfied: msg.length > 0,
      nodes: ids(msg.length > 0 ? msg : a.compute),
      recommendation: "Decouple long-running or bursty work with Service Bus, Event Hubs, Event Grid or Storage queues.",
      reference: WAF_REFERENCES.reliability,
    });
  }
  if (a.dataStores.length > 0) {
    const bk = [...a.withCap("backup"), ...a.withCap("disaster-recovery")];
    const declared = a.dataStores.filter((n) => a.declares(n, ["backup", "pitr", "geoReplication", "replication"]));
    add({
      id: "waf-rel-backup",
      pillar: "reliability",
      title: "Data has a backup and recovery strategy",
      satisfied: bk.length > 0 || declared.length === a.dataStores.length,
      nodes: ids(bk.length > 0 ? bk : a.dataStores),
      recommendation: "Add Azure Backup or Site Recovery, or declare backup/geo-replication on each data store, and define RTO/RPO.",
      reference: DOCS.backup,
    });
  }

  // Security
  const identity = a.withCap("identity");
  add({
    id: "waf-sec-identity",
    pillar: "security",
    title: "A central identity provider authenticates users and operators",
    satisfied: identity.length > 0,
    nodes: ids(identity),
    recommendation: "Use Microsoft Entra ID for user and operator authentication (with Conditional Access).",
    reference: DOCS.entra,
  });
  // Every workload that reaches a data store or a vault needs its own credential-free identity:
  // a managed identity declared on the node (properties.identity such as "system-assigned", or
  // properties.managedIdentity) or a connected managed identity. Other identity descriptions, such as
  // a service principal with a client secret, are stored credentials.
  const accessors = a.nodes.filter(
    (n) =>
      a.tierOf(n) === "compute" &&
      (diagram.connections ?? []).some((c) => c.from === n.id && (a.caps.get(c.to)?.has("data-store") || a.caps.get(c.to)?.has("secrets"))),
  );
  if (accessors.length > 0) {
    const managed = (/** @type {DiagramNode} */ n) =>
      a.declares(n, ["managedIdentity"]) || MANAGED_IDENTITY_VALUE.test(normalizeText(String(n.properties?.identity ?? "")));
    const missing = accessors.filter((n) => !managed(n) && !a.connectedTo(n, "workload-identity"));
    add({
      id: "waf-sec-workload-identity",
      pillar: "security",
      title: "Workloads use managed identities instead of stored credentials",
      satisfied: missing.length === 0,
      nodes: ids(missing.length > 0 ? missing : [...accessors, ...a.withCap("workload-identity")]),
      recommendation:
        "Assign a managed identity to each workload that accesses data or secrets (properties.identity, or connect it to a Managed Identity node) and grant least-privilege RBAC.",
      reference: DOCS.managedIdentity,
    });
  }
  const secrets = a.withCap("secrets");
  add({
    id: "waf-sec-secrets",
    pillar: "security",
    title: "Secrets, keys and certificates are stored in a managed vault",
    satisfied: secrets.length > 0,
    nodes: ids(secrets),
    recommendation: "Store secrets, keys and certificates in Azure Key Vault and reference them from app configuration.",
    reference: DOCS.keyVault,
  });
  if (a.clients.length > 0 || a.has("entry-point")) {
    // Only a WAF counts here: a network firewall or DDoS protection does not inspect HTTP traffic.
    const edge = a.withCap("web-application-firewall");
    add({
      id: "waf-sec-edge",
      pillar: "security",
      title: "Public ingress is protected by a web application firewall",
      satisfied: edge.length > 0,
      nodes: ids(edge.length > 0 ? edge : a.withCap("entry-point")),
      recommendation:
        "Put Azure Front Door Premium or Application Gateway with a WAF policy in front of public endpoints (record it as properties.waf or a WAF SKU, or draw the WAF policy).",
      reference: DOCS.waf,
    });
  }
  if (a.dataStores.length > 0) {
    const iconOf = (/** @type {DiagramNode} */ n) => ctx.registry.serviceOf(n)?.service.iconId ?? n.iconId ?? "";
    const exposed = exposedDataStores(diagram, a.dataStores, (id) => a.caps.get(id), (g) => ctx.registry.isNetworkGroup(g), {
      explicitOnly: (n) => !VNET_INJECTED_DATA_ICON_IDS.has(iconOf(n)),
    });
    const satisfied = exposed.length === 0;
    add({
      id: "waf-sec-network",
      pillar: "security",
      title: "Data services are reachable only over private networking",
      satisfied,
      nodes: ids(satisfied ? a.dataStores : exposed),
      recommendation:
        "Disable public network access on each data service (properties.publicNetworkAccess: disabled) and reach it through a private endpoint; a private endpoint alone does not turn off the public endpoint.",
      reference: DOCS.privateEndpoint,
    });
  }
  const posture = a.withCap("threat-protection");
  add({
    id: "waf-sec-posture",
    pillar: "security",
    title: "Security posture and threat detection are enabled",
    satisfied: posture.length > 0,
    nodes: ids(posture),
    recommendation: "Enable Microsoft Defender for Cloud plans for the services used (or confirm the platform landing zone does).",
    reference: DOCS.defender,
  });

  // Cost optimization
  if (a.compute.length > 0) {
    const elastic = [...a.withCap("serverless"), ...a.withCap("autoscale"), ...a.compute.filter((n) => a.declares(n, ["autoscale"]))];
    add({
      id: "waf-cost-elastic",
      pillar: "cost",
      title: "Compute scales with demand instead of being provisioned for peak",
      satisfied: elastic.length > 0,
      nodes: ids(elastic.length > 0 ? elastic : a.compute),
      recommendation: "Prefer consumption or autoscaling hosting (Functions, Container Apps, App Service autoscale, AKS cluster autoscaler).",
      reference: DOCS.autoscale,
    });
    const sized = [...a.compute, ...a.dataStores];
    const unsized = sized.filter((n) => !a.records(n, ["sku", "tier", "size"]));
    add({
      id: "waf-cost-sizing",
      pillar: "cost",
      title: "SKUs are chosen deliberately for compute and data services",
      satisfied: unsized.length === 0,
      nodes: ids(unsized.length > 0 ? unsized : sized),
      recommendation: "Record the intended SKU or tier for each compute and data service (properties.sku) and validate it against load estimates.",
      reference: WAF_REFERENCES.cost,
    });
  }
  const cost = a.withCap("cost-management");
  add({
    id: "waf-cost-visibility",
    pillar: "cost",
    title: "Budgets and cost alerts are in place",
    satisfied: cost.length > 0,
    nodes: ids(cost),
    recommendation: "Configure Microsoft Cost Management budgets and alerts for the workload's resource groups.",
    reference: DOCS.costManagement,
  });

  // Operational excellence
  const obs = a.withCap("observability");
  add({
    id: "waf-ops-monitoring",
    pillar: "operations",
    title: "Logs, metrics and traces flow into Azure Monitor",
    satisfied: obs.length > 0,
    nodes: ids(obs),
    recommendation: "Send diagnostics to a Log Analytics workspace and instrument applications with Application Insights.",
    reference: DOCS.monitor,
  });
  const cicd = a.withCap("ci-cd");
  add({
    id: "waf-ops-cicd",
    pillar: "operations",
    title: "Deployments are automated from source control",
    satisfied: cicd.length > 0,
    nodes: ids(cicd),
    recommendation: "Deploy infrastructure and code through CI/CD pipelines (GitHub Actions or Azure Pipelines) using infrastructure as code.",
    reference: WAF_REFERENCES.operations,
  });

  // Performance efficiency
  if (a.compute.length > 0) {
    const scale = [...a.withCap("autoscale"), ...a.withCap("serverless"), ...a.compute.filter((n) => a.declares(n, ["autoscale"]))];
    add({
      id: "waf-perf-scale",
      pillar: "performance",
      title: "The compute platform scales out automatically",
      satisfied: scale.length > 0,
      nodes: ids(scale.length > 0 ? scale : a.compute),
      recommendation: "Configure autoscale rules on the hosting platform based on load metrics.",
      reference: DOCS.autoscale,
    });
  }
  if (a.dataStores.length > 0) {
    const cache = a.withCap("caching");
    add({
      id: "waf-perf-caching",
      pillar: "performance",
      title: "Hot data and static content are cached",
      satisfied: cache.length > 0,
      nodes: ids(cache.length > 0 ? cache : a.dataStores),
      recommendation: "Cache hot reads with Azure Cache for Redis and static content with Azure Front Door or CDN.",
      reference: DOCS.redis,
    });
  }
  return checks;
}

/**
 * @param {string} iconId
 * @param {string} name
 * @returns {string | null} Problem description, or null when the name follows CAF guidance.
 */
export function cafNameProblem(iconId, name) {
  if (STORAGE_ICON_IDS.has(iconId)) {
    if (!/^st[a-z0-9]{1,22}$/.test(name)) return "storage account names use the 'st' prefix and 3–24 lowercase letters or digits (no hyphens)";
    return null;
  }
  if (iconId === "container-registry") {
    if (!/^cr[a-zA-Z0-9]{3,48}$/.test(name)) return "container registry names use the 'cr' prefix and 5–50 letters or digits (no hyphens)";
    return null;
  }
  if (iconId === "key-vault" && !/^[a-zA-Z][a-zA-Z0-9-]{1,22}[a-zA-Z0-9]$/.test(name)) {
    return "Key Vault names are 3–24 characters: letters, digits and hyphens, starting with a letter";
  }
  const prefix = CAF_ABBREVIATIONS[iconId];
  if (!prefix) return null;
  if (!name.toLowerCase().startsWith(`${prefix}-`)) return `expected the '${prefix}-' prefix`;
  return null;
}

/**
 * CAF design-area checks for the Azure parts of a design.
 * @param {Diagram} diagram
 * @param {RuleContext} ctx
 * @returns {Finding[]}
 */
export function azureValidate(diagram, ctx) {
  const a = analyze(diagram, ctx.registry);
  if (a.azure.length === 0) return [];
  /** @type {Finding[]} */
  const findings = [];
  /**
   * @param {string} id
   * @param {string} area
   * @param {"pass" | "warn" | "info"} status
   * @param {string} message
   * @param {string} recommendation
   * @param {string} reference
   * @param {string[]} [nodes]
   */
  const add = (id, area, status, message, recommendation, reference, nodes) =>
    findings.push({ id, status, category: `CAF: ${area}`, framework: "caf", source: "azure", message, recommendation, reference, ...(nodes?.length ? { nodes } : {}) });

  const identity = a.withCap("identity");
  add(
    "caf-identity",
    "Identity and access management",
    identity.length > 0 ? "pass" : "warn",
    identity.length > 0 ? "Microsoft Entra ID (or another identity provider) is part of the design." : "No identity provider is shown.",
    identity.length > 0 ? "Use Entra ID groups and Azure RBAC; prefer managed identities for workloads." : "Add Microsoft Entra ID and describe how users, operators and workloads authenticate.",
    CAF_REFERENCES.identity,
    ids(identity),
  );

  if (a.dataStores.length > 0 || a.compute.length > 0) {
    const privateNet = a.has("private-networking") || a.networkGroups.length > 0;
    add(
      "caf-network",
      "Network topology and connectivity",
      privateNet ? "pass" : "warn",
      privateNet ? "The design places workloads in a virtual network or uses private endpoints." : "No virtual network, subnet or private endpoint is shown for the workload.",
      privateNet
        ? "Connect the workload VNet to the hub (or Virtual WAN) of the platform landing zone and use Private DNS zones for private endpoints."
        : "Group protected services in a VNet (group type 'vnet') and reach PaaS data services through private endpoints.",
      CAF_REFERENCES.network,
      ids(privateNet ? a.withCap("private-networking") : a.dataStores),
    );
  }

  const orgGroups = a.groups.filter((g) => ORGANIZATION_GROUP_TYPES.has(g.type ?? ""));
  add(
    "caf-resource-org",
    "Resource organization",
    orgGroups.length > 0 ? "pass" : "info",
    orgGroups.length > 0
      ? `Resource organization is shown (${orgGroups.map((g) => g.label).join(", ")}).`
      : "The design does not show subscriptions or resource groups.",
    orgGroups.length > 0
      ? "Keep workload resources in an application landing zone subscription with consistent tags (owner, environment, cost center)."
      : "State which landing zone subscription and resource groups host the workload, and the tagging standard.",
    CAF_REFERENCES.resourceOrg,
  );

  const named = a.azure.filter((n) => n.properties?.name && n.iconId);
  if (named.length > 0) {
    const problems = named
      .map((n) => ({ node: n, problem: cafNameProblem(/** @type {string} */ (n.iconId), /** @type {string} */ (n.properties?.name)) }))
      .filter((p) => p.problem);
    add(
      "caf-naming",
      "Resource organization",
      problems.length > 0 ? "warn" : "pass",
      problems.length > 0
        ? `Resource names do not follow CAF abbreviations: ${problems.map((p) => `${p.node.properties?.name} (${p.problem})`).join("; ")}.`
        : "Resource names follow CAF abbreviations.",
      problems.length > 0 ? "Use the CAF resource abbreviation as the name prefix, e.g. app-orders-prod-weu-001." : "No action required.",
      CAF_REFERENCES.naming,
      problems.map((p) => p.node.id),
    );
  }

  const governance = a.withCap("governance");
  const policies = (ctx.policies ?? []).filter((p) => p.enabled !== false && p.rule);
  add(
    "caf-governance",
    "Governance",
    governance.length > 0 || policies.length > 0 ? "pass" : "info",
    governance.length > 0 || policies.length > 0
      ? "Governance controls are defined (Azure Policy or team policies)."
      : "No governance controls are shown.",
    "Enforce guardrails with Azure Policy (allowed regions and SKUs, required tags, deny public endpoints), or confirm the platform landing zone assigns them.",
    CAF_REFERENCES.governance,
    ids(governance),
  );

  const obs = a.withCap("observability");
  add(
    "caf-management",
    "Management",
    obs.length > 0 ? "pass" : "warn",
    obs.length > 0 ? "Monitoring is part of the design." : "No monitoring or log collection is shown.",
    obs.length > 0
      ? "Send platform and resource logs to the central Log Analytics workspace and define alert rules."
      : "Add Azure Monitor, Log Analytics and Application Insights.",
    CAF_REFERENCES.management,
    ids(obs),
  );

  const posture = a.withCap("threat-protection");
  add(
    "caf-security",
    "Security",
    posture.length > 0 ? "pass" : "info",
    posture.length > 0 ? "Security posture management or SIEM is part of the design." : "Microsoft Defender for Cloud or Sentinel is not shown.",
    "Enable Defender for Cloud plans for the workload services and connect logs to Microsoft Sentinel, or confirm the platform provides them.",
    CAF_REFERENCES.security,
    ids(posture),
  );

  if (a.dataStores.length > 0) {
    const bcdr = [...a.withCap("backup"), ...a.withCap("disaster-recovery")];
    const declared = a.dataStores.filter((n) => a.declares(n, [...REDUNDANCY_KEYS, "backup"]));
    const ok = bcdr.length > 0 || declared.length === a.dataStores.length;
    add(
      "caf-bcdr",
      "Business continuity and disaster recovery",
      ok ? "pass" : "warn",
      ok ? "Backup, replication or redundancy is defined for the data services." : "No backup, replication or redundancy is defined for the data services.",
      "Define RTO/RPO, enable backups or geo-replication for each data store, and test restores.",
      CAF_REFERENCES.bcdr,
      ids(ok ? bcdr : a.dataStores.filter((n) => !declared.includes(n))),
    );
  }

  const cicd = a.withCap("ci-cd");
  add(
    "caf-automation",
    "Platform automation and DevOps",
    cicd.length > 0 ? "pass" : "warn",
    cicd.length > 0 ? "Source control and CI/CD are part of the design." : "No source control or CI/CD component is shown.",
    cicd.length > 0
      ? "Deploy with infrastructure as code (Bicep or Terraform) from the pipeline."
      : "Add GitHub (or Azure DevOps) and deploy infrastructure and code through pipelines.",
    CAF_REFERENCES.automation,
    ids(cicd),
  );
  return findings;
}
