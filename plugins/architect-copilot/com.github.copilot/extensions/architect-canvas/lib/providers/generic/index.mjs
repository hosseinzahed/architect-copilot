// @ts-check
// Generic provider pack: neutral icons, group types and keywords for components that have no
// platform pack (users, on-premises systems, external SaaS, other clouds until their packs exist).
// Icons are original, simple line drawings so the pack carries no third-party icon terms.

const STROKE = "#475569";
const FILL = "#f1f5f9";
const ACCENT = "#2563eb";

/** @param {string} body */
const svg = (body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48" fill="none" stroke="${STROKE}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

/** @type {Record<string, { title: string, category: string, svg: string }>} */
const ICONS = {
  user: {
    title: "User",
    category: "actors",
    svg: svg(`<circle cx="24" cy="15" r="8" fill="${FILL}"/><path d="M8 42c0-9 7-15 16-15s16 6 16 15" fill="${FILL}"/>`),
  },
  users: {
    title: "Users",
    category: "actors",
    svg: svg(`<circle cx="17" cy="16" r="6" fill="${FILL}"/><circle cx="32" cy="16" r="6" fill="${FILL}"/><path d="M5 40c0-7 5-12 12-12s12 5 12 12" fill="${FILL}"/><path d="M27 29c2-1 3-1 5-1 7 0 11 5 11 12H31"/>`),
  },
  browser: {
    title: "Browser",
    category: "clients",
    svg: svg(`<rect x="5" y="8" width="38" height="32" rx="3" fill="${FILL}"/><path d="M5 16h38"/><circle cx="10" cy="12" r="1" fill="${STROKE}"/><circle cx="14" cy="12" r="1" fill="${STROKE}"/><path d="M12 24h16M12 30h24" stroke="${ACCENT}"/>`),
  },
  mobile: {
    title: "Mobile app",
    category: "clients",
    svg: svg(`<rect x="14" y="4" width="20" height="40" rx="3" fill="${FILL}"/><path d="M21 38h6"/><path d="M18 12h12M18 18h12M18 24h8" stroke="${ACCENT}"/>`),
  },
  internet: {
    title: "Internet",
    category: "network",
    svg: svg(`<circle cx="24" cy="24" r="18" fill="${FILL}"/><path d="M6 24h36M24 6c6 5 8 11 8 18s-2 13-8 18c-6-5-8-11-8-18s2-13 8-18z" stroke="${ACCENT}"/>`),
  },
  "on-premises": {
    title: "On-premises server",
    category: "infrastructure",
    svg: svg(`<rect x="8" y="6" width="32" height="10" rx="2" fill="${FILL}"/><rect x="8" y="19" width="32" height="10" rx="2" fill="${FILL}"/><rect x="8" y="32" width="32" height="10" rx="2" fill="${FILL}"/><path d="M13 11h2M13 24h2M13 37h2" stroke="${ACCENT}"/><path d="M28 11h7M28 24h7M28 37h7"/>`),
  },
  database: {
    title: "Database",
    category: "database",
    svg: svg(`<ellipse cx="24" cy="10" rx="15" ry="5" fill="${FILL}"/><path d="M9 10v28c0 3 7 5 15 5s15-2 15-5V10" fill="${FILL}"/><path d="M9 19c0 3 7 5 15 5s15-2 15-5M9 28c0 3 7 5 15 5s15-2 15-5" stroke="${ACCENT}"/>`),
  },
  queue: {
    title: "Queue",
    category: "messaging",
    svg: svg(`<rect x="4" y="16" width="10" height="16" rx="2" fill="${FILL}"/><rect x="16" y="16" width="10" height="16" rx="2" fill="${FILL}"/><rect x="28" y="16" width="10" height="16" rx="2" fill="${FILL}"/><path d="M40 24h5M42 21l3 3-3 3" stroke="${ACCENT}"/>`),
  },
  cache: {
    title: "Cache",
    category: "database",
    svg: svg(`<rect x="6" y="8" width="36" height="32" rx="4" fill="${FILL}"/><path d="M26 13l-8 12h7l-3 10 9-13h-7l2-9z" fill="${ACCENT}" stroke="${ACCENT}"/>`),
  },
  api: {
    title: "API",
    category: "integration",
    svg: svg(`<rect x="5" y="8" width="38" height="32" rx="4" fill="${FILL}"/><path d="M17 16l-6 8 6 8M31 16l6 8-6 8M27 14l-6 20" stroke="${ACCENT}"/>`),
  },
  storage: {
    title: "File storage",
    category: "storage",
    svg: svg(`<path d="M12 4h17l9 9v31H12z" fill="${FILL}"/><path d="M29 4v9h9"/><path d="M17 24h16M17 30h16M17 36h10" stroke="${ACCENT}"/>`),
  },
  "code-repository": {
    title: "Code repository",
    category: "devops",
    svg: svg(`<rect x="6" y="6" width="36" height="36" rx="4" fill="${FILL}"/><circle cx="17" cy="15" r="3" stroke="${ACCENT}"/><circle cx="17" cy="34" r="3" stroke="${ACCENT}"/><circle cx="31" cy="20" r="3" stroke="${ACCENT}"/><path d="M17 18v13M31 23c0 6-6 6-12 9" stroke="${ACCENT}"/>`),
  },
  service: {
    title: "Service",
    category: "compute",
    svg: svg(`<path d="M24 4l17 10v20L24 44 7 34V14z" fill="${FILL}"/><path d="M7 14l17 10 17-10M24 24v20" stroke="${ACCENT}"/>`),
  },
  container: {
    title: "Container",
    category: "compute",
    svg: svg(`<rect x="5" y="10" width="38" height="28" rx="3" fill="${FILL}"/><path d="M14 10v28M24 10v28M34 10v28" stroke="${ACCENT}"/>`),
  },
  function: {
    title: "Function",
    category: "compute",
    svg: svg(`<rect x="6" y="6" width="36" height="36" rx="6" fill="${FILL}"/><path d="M16 36l8-16M20 12c4 0 5 3 6 6l6 18" stroke="${ACCENT}"/>`),
  },
  gateway: {
    title: "Gateway",
    category: "networking",
    svg: svg(`<path d="M24 4l16 6v12c0 10-7 18-16 22C15 40 8 32 8 22V10z" fill="${FILL}"/><path d="M16 24h16M27 19l5 5-5 5" stroke="${ACCENT}"/>`),
  },
  identity: {
    title: "Identity provider",
    category: "security",
    svg: svg(`<rect x="10" y="20" width="28" height="22" rx="3" fill="${FILL}"/><path d="M16 20v-6a8 8 0 0 1 16 0v6"/><circle cx="24" cy="30" r="3" stroke="${ACCENT}"/><path d="M24 33v4" stroke="${ACCENT}"/>`),
  },
  monitoring: {
    title: "Monitoring",
    category: "monitoring",
    svg: svg(`<rect x="5" y="8" width="38" height="26" rx="3" fill="${FILL}"/><path d="M10 26l7-8 6 5 7-10 8 7" stroke="${ACCENT}"/><path d="M18 42h12M24 34v8"/>`),
  },
  "external-system": {
    title: "External system",
    category: "external",
    svg: svg(`<rect x="6" y="10" width="28" height="28" rx="3" fill="${FILL}" stroke-dasharray="4 3"/><path d="M26 22h16M36 16l6 6-6 6" stroke="${ACCENT}"/>`),
  },
  device: {
    title: "Device",
    category: "clients",
    svg: svg(`<rect x="10" y="10" width="28" height="28" rx="4" fill="${FILL}"/><rect x="18" y="18" width="12" height="12" rx="1" stroke="${ACCENT}"/><path d="M18 6v4M24 6v4M30 6v4M18 38v4M24 38v4M30 38v4M6 18h4M6 24h4M6 30h4M38 18h4M38 24h4M38 30h4"/>`),
  },
};

/** @type {import("../registry.mjs").ProviderPack} */
export const genericPack = {
  id: "generic",
  displayName: "Generic",
  description:
    "Provider-neutral icons and group types for users, clients, on-premises systems, external SaaS and platforms without a dedicated provider pack.",
  icons: Object.entries(ICONS).map(([id, icon]) => ({ id, title: icon.title, category: icon.category, aliases: [], curated: true })),
  loadIconSvg: (icon) => ICONS[icon.id]?.svg,
  services: [],
  groupTypes: [
    { type: "zone", label: "Logical zone", keywords: ["zone", "tier", "layer"], fill: "#dae8fc", stroke: "#6c8ebf" },
    { type: "network", label: "Network boundary", network: true, keywords: ["network", "vpc", "subnet", "vnet"], fill: "#fff2cc", stroke: "#d6b656" },
    { type: "boundary", label: "Trust boundary", keywords: ["boundary", "trust boundary", "dmz"], fill: "#f8cecc", stroke: "#b85450" },
    { type: "region", label: "Region", keywords: ["region", "geo"], fill: "#e1d5e7", stroke: "#9673a6" },
    { type: "environment", label: "Environment", keywords: ["environment", "prod", "production", "staging", "dev"], fill: "#d5e8d4", stroke: "#82b366" },
    { type: "on-premises", label: "On-premises", keywords: ["on premises", "on prem", "datacenter", "data center"], fill: "#f5f5f5", stroke: "#666666" },
  ],
  frameworks: [],
  keywordIcons: [
    { keywords: ["users", "customers", "employees"], iconId: "users" },
    { keywords: ["user", "customer", "employee", "end user", "consumer", "operator", "admin"], iconId: "user" },
    { keywords: ["browser", "web client", "spa", "frontend client"], iconId: "browser" },
    { keywords: ["mobile", "ios", "android", "phone"], iconId: "mobile" },
    { keywords: ["iot device", "device", "sensor"], iconId: "device" },
    { keywords: ["internet", "public internet", "www"], iconId: "internet" },
    { keywords: ["on premises", "on prem", "datacenter", "data center", "legacy", "mainframe", "server"], iconId: "on-premises" },
    { keywords: ["github", "gitlab", "repository", "repo", "source control", "git"], iconId: "code-repository" },
    { keywords: ["queue", "broker", "kafka", "rabbitmq", "topic", "message bus"], iconId: "queue" },
    { keywords: ["cache", "caching", "in memory"], iconId: "cache" },
    { keywords: ["database", "db", "data store", "datastore", "postgres", "mysql", "mongodb", "sql"], iconId: "database" },
    { keywords: ["file", "files", "document", "blob", "bucket", "object storage", "storage"], iconId: "storage" },
    { keywords: ["identity", "idp", "sso", "oauth", "auth", "okta", "auth0"], iconId: "identity" },
    { keywords: ["monitoring", "observability", "datadog", "splunk", "grafana", "prometheus", "logging"], iconId: "monitoring" },
    { keywords: ["gateway", "proxy", "load balancer", "ingress", "cdn", "waf"], iconId: "gateway" },
    { keywords: ["api", "rest api", "graphql", "endpoint", "webhook"], iconId: "api" },
    { keywords: ["function", "lambda", "serverless"], iconId: "function" },
    { keywords: ["container", "docker", "kubernetes", "pod"], iconId: "container" },
    { keywords: ["external", "saas", "third party", "partner"], iconId: "external-system" },
  ],
  iconCapabilities: {
    identity: ["identity"],
    queue: ["messaging"],
    cache: ["caching"],
    database: ["data-store"],
    storage: ["data-store"],
    monitoring: ["observability"],
    gateway: ["entry-point"],
    function: ["serverless"],
    "code-repository": ["ci-cd"],
  },
  capabilityKeywords: [
    ["identity", ["identity provider", "user identity", "customer identity", "idp", "sso", "single sign on", "oauth", "oidc", "iam", "auth0", "okta", "cognito", "keycloak", "active directory"]],
    ["workload-identity", ["managed identity", "workload identity", "service account", "iam role"]],
    ["secrets", ["secret", "secrets", "vault", "kms", "secrets manager", "key management", "hsm"]],
    ["observability", ["monitor", "monitoring", "observability", "logging", "logs", "metrics", "tracing", "apm", "telemetry", "cloudwatch", "datadog", "new relic", "splunk", "grafana", "prometheus", "opentelemetry"]],
    ["backup", ["backup", "backups", "snapshot", "snapshots", "point in time restore"]],
    ["disaster-recovery", ["disaster recovery", "dr site", "failover", "geo replication", "cross region replication"]],
    ["ingress-protection", ["waf", "web application firewall", "firewall", "ddos", "cloud armor", "shield"]],
    ["web-application-firewall", ["waf", "web application firewall", "cloud armor"]],
    ["entry-point", ["api gateway", "load balancer", "cdn", "ingress", "ingress controller", "reverse proxy", "cloudfront", "alb", "elb", "nginx", "edge gateway"]],
    ["load-balancing", ["load balancer", "load balancing", "alb", "elb", "nlb", "global accelerator"]],
    ["caching", ["cache", "caching", "redis", "memcached", "cdn", "cloudfront", "elasticache"]],
    ["messaging", ["queue", "queues", "topic", "broker", "kafka", "rabbitmq", "sqs", "sns", "pub sub", "pubsub", "event bus", "eventbridge", "kinesis", "nats", "message bus"]],
    ["serverless", ["serverless", "lambda", "function", "functions", "cloud run", "fargate"]],
    ["autoscale", ["autoscale", "autoscaling", "auto scaling", "kubernetes", "eks", "gke"]],
    ["ci-cd", ["github", "gitlab", "bitbucket", "jenkins", "github actions", "circleci", "argo cd", "argocd", "ci cd", "ci pipeline", "cd pipeline", "build pipeline", "release pipeline", "deployment pipeline", "deploy pipeline", "source control", "git", "git repository", "git repo", "code repository", "source repository"]],
    ["private-networking", ["private endpoint", "private link", "privatelink", "vpc", "private service connect", "vpn"]],
    ["governance", ["policy", "policies", "governance", "organizations", "scp"]],
    ["threat-protection", ["siem", "guardduty", "security hub", "security command center", "threat detection"]],
    ["cost-management", ["cost", "budget", "budgets", "billing", "finops"]],
    ["data-store", ["database", "db", "sql", "postgres", "postgresql", "mysql", "mongodb", "dynamodb", "cassandra", "storage", "bucket", "s3", "blob", "data lake", "warehouse", "bigquery", "redshift", "firestore", "spanner"]],
  ],
  tierKeywords: [
    ["security", ["key vault", "secret", "secrets", "vault", "identity", "iam", "sso", "entra", "active directory", "kms", "defender", "sentinel", "policy"]],
    ["monitoring", ["monitor", "monitoring", "insights", "log analytics", "logging", "metrics", "tracing", "alert", "alerts", "grafana", "prometheus"]],
    ["observability", ["datadog", "new relic", "splunk", "opentelemetry", "observability"]],
    ["data", ["sql", "postgres", "postgresql", "mysql", "mariadb", "cosmos", "database", "db", "redis", "cache", "mongodb", "dynamodb", "cassandra"]],
    ["storage", ["storage", "blob", "bucket", "s3", "file share", "files", "data lake", "disk", "object storage"]],
    ["edge", ["front door", "cdn", "traffic manager", "gateway", "load balancer", "dns", "waf", "firewall", "ingress", "proxy", "api management"]],
    ["integration", ["service bus", "event hub", "event hubs", "event grid", "queue", "kafka", "topic", "broker", "logic apps", "workflow"]],
    ["ai", ["openai", "ai search", "cognitive", "machine learning", "llm", "model", "foundry", "bedrock", "vertex", "sagemaker", "search"]],
    ["devops", ["devops", "github", "gitlab", "pipeline", "ci", "cd", "registry", "repository", "repo"]],
    ["support", ["backup", "site recovery", "bastion", "automation", "runbook"]],
    ["client", ["user", "users", "browser", "mobile", "customer", "customers", "client", "device", "partner"]],
    ["compute", ["app service", "function", "functions", "container", "containers", "kubernetes", "aks", "eks", "gke", "vm", "virtual machine", "api", "frontend", "backend", "web app", "service", "worker", "server"]],
  ],
};
