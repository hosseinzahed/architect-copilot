// @ts-check
// Provider-neutral capability vocabulary. Provider packs map their services (and generic keywords)
// onto these capabilities; the core baseline checks and generic pillar checks only reason about
// capabilities, never about product names.

/** @type {Record<string, string>} */
export const CAPABILITIES = {
  identity: "Identity provider or user authentication",
  "workload-identity": "Credential-free workload identity (managed identity, service account, IAM role)",
  secrets: "Secret, key or certificate management",
  observability: "Monitoring, logging, tracing or alerting",
  backup: "Backup or point-in-time restore",
  "disaster-recovery": "Cross-region replication or site recovery",
  "ingress-protection": "Web application firewall, network firewall or DDoS protection",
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
