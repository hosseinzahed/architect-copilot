// @ts-check
// Azure provider pack: official Microsoft Azure Architecture Icons, Azure service vocabulary,
// Azure group types, Azure WAF + CAF rules and Microsoft Learn research hints.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AZURE_CAPABILITIES, AZURE_SERVICES } from "./services.mjs";
import { azurePillarChecks, azureValidate, CAF_REFERENCES, WAF_REFERENCES } from "./rules.mjs";

const PACK_DIR = path.dirname(fileURLToPath(import.meta.url));

/** @type {import("../registry.mjs").IconEntry[] | null} */
let iconCache = null;

/** @returns {import("../registry.mjs").IconEntry[]} */
function loadIcons() {
  if (iconCache) return iconCache;
  const manifest = JSON.parse(readFileSync(path.join(PACK_DIR, "manifest.json"), "utf8"));
  iconCache = Array.isArray(manifest.icons) ? manifest.icons : [];
  return iconCache;
}

/** @param {import("../registry.mjs").IconEntry} icon */
function loadIconSvg(icon) {
  if (!icon.file || icon.file.includes("/") || icon.file.includes("\\")) return undefined;
  try {
    return readFileSync(path.join(PACK_DIR, "icons", icon.file), "utf8").trim();
  } catch {
    return undefined;
  }
}

/** @type {import("../registry.mjs").ProviderPack} */
export const azurePack = {
  id: "azure",
  displayName: "Microsoft Azure",
  description:
    "Official Microsoft Azure Architecture Icons, Azure service vocabulary, Azure Well-Architected Framework pillar checks and Cloud Adoption Framework landing-zone design-area checks.",
  get icons() {
    return loadIcons();
  },
  loadIconSvg,
  services: AZURE_SERVICES.map((service) => ({
    ...service,
    capabilities: service.iconId ? (AZURE_CAPABILITIES[service.iconId] ?? []) : [],
  })),
  groupTypes: [
    { type: "management-group", label: "Management group", keywords: ["management group", "mg"], fill: "#f5f5f5", stroke: "#666666" },
    { type: "subscription", label: "Subscription", keywords: ["subscription", "sub"], fill: "#fef9e7", stroke: "#b9a44c" },
    { type: "landing-zone", label: "Landing zone", keywords: ["landing zone", "alz"], fill: "#e8f4fd", stroke: "#4a90c2" },
    { type: "resource-group", label: "Resource group", keywords: ["resource group", "rg"], fill: "#eef3fb", stroke: "#7a9cc6" },
    { type: "vnet", label: "Virtual network", network: true, keywords: ["vnet", "virtual network", "hub network", "spoke network"], fill: "#e7f3e1", stroke: "#5c9e3f" },
    { type: "subnet", label: "Subnet", network: true, keywords: ["subnet", "snet"], fill: "#f0f7ec", stroke: "#82b366" },
  ],
  frameworks: [
    {
      id: "waf",
      name: "Azure Well-Architected Framework",
      url: WAF_REFERENCES.overview,
      description: "Five pillars: reliability, security, cost optimization, operational excellence and performance efficiency.",
    },
    {
      id: "caf",
      name: "Cloud Adoption Framework (Ready: landing-zone design areas)",
      url: CAF_REFERENCES.overview,
      description:
        "Identity and access, network topology, resource organization and naming, governance, management, security, BCDR and platform automation.",
    },
  ],
  research: {
    mcpServer: "microsoft-learn",
    tools: ["microsoft-learn-microsoft_docs_search", "microsoft-learn-microsoft_docs_fetch"],
    sources: [
      "Azure Architecture Center reference architectures (learn.microsoft.com/azure/architecture)",
      "Azure Well-Architected Framework service guides (learn.microsoft.com/azure/well-architected/service-guides)",
      "Cloud Adoption Framework landing-zone design areas (learn.microsoft.com/azure/cloud-adoption-framework)",
      "Azure product documentation: limits, SKUs, networking and security baselines",
    ],
    topicHints: [
      "Azure Architecture Center reference architecture for <workload>",
      "Azure Well-Architected Framework service guide for <service>",
      "<service> private endpoint and network security baseline",
      "<service> availability zones, reliability and disaster recovery",
      "Cloud Adoption Framework landing zone <design area> for <workload>",
    ],
  },
  matchesService: (service) => /^(azure|microsoft)\b/i.test(service.trim()),
  tierKeywords: [
    ["security", ["key vault", "entra", "active directory", "managed identity", "defender", "sentinel", "purview", "azure policy"]],
    ["monitoring", ["azure monitor", "application insights", "app insights", "log analytics", "workbooks"]],
    ["edge", ["front door", "application gateway", "traffic manager", "api management", "expressroute", "private endpoint", "private link"]],
    ["integration", ["service bus", "event hub", "event hubs", "event grid", "logic apps", "signalr"]],
    ["ai", ["openai", "ai search", "cognitive", "ai foundry", "synapse", "data factory", "databricks", "stream analytics"]],
    ["data", ["cosmos", "sql database", "sql managed instance"]],
    ["devops", ["azure devops", "container registry", "azure pipelines"]],
    ["support", ["site recovery", "azure backup", "bastion"]],
    ["compute", ["app service", "container apps", "aks", "static web apps", "azure functions", "function app"]],
  ],
  validate: (diagram, ctx) => azureValidate(diagram, ctx),
  pillarChecks: (diagram, ctx) => azurePillarChecks(diagram, ctx),
};
