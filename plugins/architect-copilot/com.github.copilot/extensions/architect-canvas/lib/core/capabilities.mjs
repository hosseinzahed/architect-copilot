// @ts-check
// Provider-neutral capability vocabulary. Provider packs map their services (and generic keywords)
// onto these capabilities; the core baseline checks and generic pillar checks only reason about
// capabilities, never about product names.
import { isAffirmative, normalizeText } from "./util.mjs";

/** @type {Record<string, string>} */
export const CAPABILITIES = {
  identity: "Identity provider or user authentication",
  "workload-identity": "Credential-free workload identity (managed identity, service account, IAM role)",
  secrets: "Secret, key or certificate management",
  observability: "Monitoring, logging, tracing or alerting",
  backup: "Backup or point-in-time restore",
  "disaster-recovery": "Cross-region replication or site recovery",
  "ingress-protection": "Web application firewall, network firewall or DDoS protection",
  "web-application-firewall": "Web application firewall (WAF policy) inspecting HTTP traffic",
  "entry-point": "Public request entry point (gateway, load balancer, CDN, API gateway)",
  "load-balancing": "Load balancing or traffic distribution",
  caching: "Caching or content delivery",
  messaging: "Asynchronous messaging, queues or event streaming",
  serverless: "Consumption-based (scale-to-zero) compute",
  autoscale: "Autoscaling compute platform",
  "ci-cd": "Source control and CI/CD",
  "private-networking": "Private networking (virtual network, private endpoints, VPN)",
  governance: "Policy and governance controls",
  "threat-protection": "Threat detection, security posture or SIEM",
  "cost-management": "Cost visibility, budgets or recommendations",
  "data-store": "Persistent data store",
};

export const CAPABILITY_IDS = new Set(Object.keys(CAPABILITIES));

const PRIVATE_ACCESS_VALUES = new Set(["private", "private only", "private endpoint only", "securedbyperimeter", "secured by perimeter"]);

/**
 * Explicit public network access setting of a node: "disabled", "enabled" or undefined.
 * @param {{ properties?: Record<string, string> }} node
 */
export function publicNetworkAccess(node) {
  const value = node.properties?.publicNetworkAccess;
  if (value === undefined || String(value).trim() === "") return undefined;
  const normalized = normalizeText(String(value));
  if (PRIVATE_ACCESS_VALUES.has(normalized) || ["disabled", "disable", "false", "no", "off", "0", "not enabled"].includes(normalized)) return "disabled";
  return isAffirmative(value) ? "enabled" : undefined;
}

/**
 * Data stores not protected by private networking, evaluated per store. A store is protected when
 * its public network access is disabled, or when it does not explicitly enable public access and
 * either sits in a network group or is connected to a private-networking component (for example
 * its private endpoint). An unrelated VPN or private endpoint elsewhere is not evidence.
 * `explicitOnly(node)` marks stores (such as managed PaaS services) whose public endpoint stays
 * open unless it is disabled: for them only an explicit "disabled" setting counts.
 * @template {{ id: string, properties?: Record<string, string> }} N
 * @param {{ connections?: Array<{ from: string, to: string }>, groups?: Array<{ id: string, label: string, type?: string, children: string[] }> }} diagram
 * @param {N[]} dataStores
 * @param {(id: string) => Set<string> | undefined} capsOf
 * @param {(group: { id: string, label: string, type?: string }) => boolean} isNetworkGroup
 * @param {{ explicitOnly?: (node: N) => boolean }} [options]
 * @returns {N[]}
 */
export function exposedDataStores(diagram, dataStores, capsOf, isNetworkGroup, options = {}) {
  const inNetwork = new Set((diagram.groups ?? []).filter((g) => isNetworkGroup(g)).flatMap((g) => g.children));
  /** @param {string} id */
  const privatelyConnected = (id) =>
    (diagram.connections ?? []).some(
      (c) => (c.from === id && capsOf(c.to)?.has("private-networking")) || (c.to === id && capsOf(c.from)?.has("private-networking")),
    );
  return dataStores.filter((n) => {
    const access = publicNetworkAccess(n);
    if (access === "disabled") return false;
    if (access === "enabled" || options.explicitOnly?.(n)) return true;
    return !inNetwork.has(n.id) && !privatelyConnected(n.id);
  });
}
