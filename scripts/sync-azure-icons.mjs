#!/usr/bin/env node
// Sync the official Microsoft Azure Architecture Icons into the Azure provider pack.
//
//   node scripts/sync-azure-icons.mjs [--zip <path>] [--url <zip-url>]
//
// Downloads (or reads) the official icon package, copies every SVG into
// lib/providers/azure/icons/<id>.svg and writes lib/providers/azure/manifest.json.
// Curated ids (the stable vocabulary the agent uses) come from CURATED below; every other icon
// gets an id derived from its file name so the full catalog stays searchable.
import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_URL = "https://arch-center.azureedge.net/icons/Azure_Public_Service_Icons_V25.zip";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACK_DIR = path.join(ROOT, "plugins", "architect-copilot", "com.github.copilot", "extensions", "architect-canvas", "lib", "providers", "azure");

// Curated iconId → official file name. Seeded from archiverge's ICON_REGISTRY. When a file name
// changes between icon releases, the numeric icon id prefix is used as a fallback match.
const CURATED = {
  // Compute
  "app-service": "10035-icon-service-App-Services.svg",
  "functions": "10029-icon-service-Function-Apps.svg",
  "virtual-machine": "10021-icon-service-Virtual-Machine.svg",
  "vmss": "10034-icon-service-VM-Scale-Sets.svg",
  "aks": "10023-icon-service-Kubernetes-Services.svg",
  "aks-automatic": "03543-icon-service-AKS-Automatic.svg",
  "container-instances": "10104-icon-service-Container-Instances.svg",
  "container-apps": "02989-icon-service-Container-Apps-Environments.svg",
  "container-registry": "10105-icon-service-Container-Registries.svg",
  "batch": "10031-icon-service-Batch-Accounts.svg",
  "spring-apps": "10370-icon-service-Azure-Spring-Apps.svg",
  "service-fabric": "10036-icon-service-Service-Fabric-Clusters.svg",
  "arc": "00756-icon-service-Azure-Arc.svg",
  "virtual-desktop": "00327-icon-service-Azure-Virtual-Desktop.svg",
  "vmware-solution": "01219-icon-service-Azure-VMware-Solution.svg",
  "red-hat-openshift": "03331-icon-service-Azure-Red-Hat-OpenShift.svg",
  "dev-box": "03250-icon-service-Microsoft-Dev-Box.svg",
  "devtest-labs": "10264-icon-service-DevTest-Labs.svg",
  "deployment-environments": "03251-icon-service-Azure-Deployment-Environments.svg",
  "fleet-manager": "03134-icon-service-Kubernetes-Fleet-Manager.svg",
  // Networking
  "front-door": "10073-icon-service-Front-Door-and-CDN-Profiles.svg",
  "application-gateway": "10076-icon-service-Application-Gateways.svg",
  "load-balancer": "10062-icon-service-Load-Balancers.svg",
  "traffic-manager": "10065-icon-service-Traffic-Manager-Profiles.svg",
  "cdn": "00056-icon-service-CDN-Profiles.svg",
  "virtual-network": "10061-icon-service-Virtual-Networks.svg",
  "vpn-gateway": "10063-icon-service-Virtual-Network-Gateways.svg",
  "expressroute": "10079-icon-service-ExpressRoute-Circuits.svg",
  "dns": "10064-icon-service-DNS-Zones.svg",
  "firewall": "10084-icon-service-Firewalls.svg",
  "ddos-protection": "10072-icon-service-DDoS-Protection-Plans.svg",
  "private-link": "00427-icon-service-Private-Link.svg",
  "private-endpoint": "02579-icon-service-Private-Endpoints.svg",
  "nat-gateway": "10310-icon-service-NAT.svg",
  "virtual-wan": "10353-icon-service-Virtual-WANs.svg",
  "bastion": "02422-icon-service-Bastions.svg",
  "waf": "10362-icon-service-Web-Application-Firewall-Policies(WAF).svg",
  "api-management": "10042-icon-service-API-Management-Services.svg",
  "network-watcher": "10066-icon-service-Network-Watcher.svg",
  "nsg": "10067-icon-service-Network-Security-Groups.svg",
  "subnet": "02742-icon-service-Subnet.svg",
  "public-ip": "10069-icon-service-Public-IP-Addresses.svg",
  "relay": "10209-icon-service-Relays.svg",
  // Databases
  "sql-database": "10130-icon-service-SQL-Database.svg",
  "sql-managed-instance": "10136-icon-service-SQL-Managed-Instance.svg",
  "postgresql": "10131-icon-service-Azure-Database-PostgreSQL-Server.svg",
  "mysql": "10122-icon-service-Azure-Database-MySQL-Server.svg",
  "cosmos-db": "10121-icon-service-Azure-Cosmos-DB.svg",
  "redis": "10137-icon-service-Cache-Redis.svg",
  "managed-redis": "03675-icon-service-Azure-Managed-Redis.svg",
  "mariadb": "10123-icon-service-Azure-Database-MariaDB-Server.svg",
  "sql-vm": "10124-icon-service-Azure-SQL-VM.svg",
  "managed-cassandra": "02663-icon-service-Managed-Instance-Apache-Cassandra.svg",
  // Storage
  "storage-account": "10086-icon-service-Storage-Accounts.svg",
  "blob-storage": "10086-icon-service-Storage-Accounts.svg",
  "file-storage": "10400-icon-service-Azure-Fileshares.svg",
  "queue-storage": "10086-icon-service-Storage-Accounts.svg",
  "table-storage": "10086-icon-service-Storage-Accounts.svg",
  "data-lake": "10090-icon-service-Data-Lake-Storage-Gen1.svg",
  "managed-disks": "10032-icon-service-Disks.svg",
  "netapp-files": "10096-icon-service-Azure-NetApp-Files.svg",
  "elastic-san": "03190-icon-service-Elastic-SAN.svg",
  "container-storage": "03401-icon-service-Azure-Container-Storage.svg",
  "data-box": "10094-icon-service-Data-Box.svg",
  // Messaging and integration
  "service-bus": "10836-icon-service-Azure-Service-Bus.svg",
  "event-hubs": "00039-icon-service-Event-Hubs.svg",
  "event-grid": "10215-icon-service-Event-Grid-Domains.svg",
  "event-grid-topics": "10206-icon-service-Event-Grid-Topics.svg",
  "logic-apps": "02631-icon-service-Logic-Apps.svg",
  "signalr": "10052-icon-service-SignalR.svg",
  "notification-hubs": "10045-icon-service-Notification-Hubs.svg",
  // Security and identity
  "entra-id": "10231-icon-service-Entra-ID-Protection.svg",
  "key-vault": "10245-icon-service-Key-Vaults.svg",
  "managed-identity": "10227-icon-service-Managed-Identities.svg",
  "sentinel": "10248-icon-service-Azure-Sentinel.svg",
  "defender-for-cloud": "10241-icon-service-Microsoft-Defender-for-Cloud.svg",
  "enterprise-applications": "10225-icon-service-Enterprise-Applications.svg",
  "policy": "10316-icon-service-Policy.svg",
  "app-configuration": "10219-icon-service-App-Configuration.svg",
  "purview": "10216-icon-service-Azure-Data-Catalog.svg",
  "content-safety": "03390-icon-service-Content-Safety.svg",
  // Monitoring
  "monitor": "00001-icon-service-Monitor.svg",
  "app-insights": "00012-icon-service-Application-Insights.svg",
  "log-analytics": "00009-icon-service-Log-Analytics-Workspaces.svg",
  "automation": "00022-icon-service-Automation-Accounts.svg",
  "managed-grafana": "02905-icon-service-Azure-Managed-Grafana.svg",
  "managed-prometheus": "033112809-icon-service-promethus.svg",
  "alerts": "00002-icon-service-Alerts.svg",
  "container-insights": "00012-icon-service-Application-Insights.svg",
  "advisor": "00003-icon-service-Advisor.svg",
  "service-health": "10004-icon-service-Service-Health.svg",
  "workbooks": "02189-icon-service-Azure-Workbooks.svg",
  // AI and machine learning
  "openai": "03438-icon-service-Azure-OpenAI.svg",
  "ai-services": "10162-icon-service-Cognitive-Services.svg",
  "machine-learning": "10166-icon-service-Machine-Learning.svg",
  "ai-search": "03321-icon-service-Serverless-Search.svg",
  "bot-service": "10165-icon-service-Bot-Services.svg",
  "ai-studio": "03513-icon-service-AI-Studio.svg",
  "ai-foundry": "035746832-icon-service-AI-Foundry.svg",
  "foundry-agent-service": "038470523-icon-service-Foundry-Agent-Service.svg",
  "foundry-models": "038470614-icon-service-Foundry-Models.svg",
  // DevOps
  "devops": "10261-icon-service-Azure-DevOps.svg",
  "load-testing": "02944-icon-service-Azure-Load-Testing.svg",
  "chaos-studio": "02223-icon-service-Azure-Chaos-Studio.svg",
  "migrate": "10281-icon-service-Azure-Migrate.svg",
  // Analytics
  "synapse": "00606-icon-service-Azure-Synapse-Analytics.svg",
  "data-factory": "10126-icon-service-Data-Factories.svg",
  "databricks": "10787-icon-service-Azure-Databricks.svg",
  "stream-analytics": "00042-icon-service-Stream-Analytics-Jobs.svg",
  "hdinsight": "10142-icon-service-HD-Insight-Clusters.svg",
  "power-bi": "03332-icon-service-Power-BI-Embedded.svg",
  "data-explorer": "10145-icon-service-Azure-Data-Explorer-Clusters.svg",
  // IoT
  "iot-hub": "10182-icon-service-IoT-Hub.svg",
  "iot-central": "10184-icon-service-IoT-Central-Applications.svg",
  "digital-twins": "01030-icon-service-Digital-Twins.svg",
  "iot-edge": "10186-icon-service-IoT-Edge.svg",
  "iot-operations": "03485-icon-service-Azure-IoT-Operations.svg",
  "maps": "10185-icon-service-Azure-Maps-Accounts.svg",
  // Web, communication, resiliency, management
  "static-web-apps": "01007-icon-service-Static-Apps.svg",
  "communication-services": "00968-icon-service-Azure-Communication-Services.svg",
  "site-recovery": "00017-icon-service-Recovery-Services-Vaults.svg",
  "backup": "02360-icon-service-Azure-Backup-Center.svg",
  "management-group": "10011-icon-service-Management-Groups.svg",
  "subscription": "10002-icon-service-Subscriptions.svg",
  "resource-group": "10007-icon-service-Resource-Groups.svg",
  "cost-management": "00004-icon-service-Cost-Management-and-Billing.svg",
  "landing-zone": "029636048-icon-service-Landing-Zone.svg",
  "users": "10230-icon-service-Users.svg",
  "browser": "10783-icon-service-Browser.svg",
  "mobile": "10822-icon-service-Mobile.svg",
};

function parseArgs(argv) {
  const args = { zip: null, url: DEFAULT_URL };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--zip") args.zip = argv[++i];
    else if (argv[i] === "--url") args.url = argv[++i];
  }
  return args;
}

/**
 * Minimal ZIP reader (stored + deflate entries) so the script has no dependencies.
 * @param {Buffer} buf
 * @returns {Array<{ name: string, data: () => Buffer }>}
 */
export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Not a zip file: end of central directory not found");
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) throw new Error("Corrupt zip central directory");
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const nameLength = buf.readUInt16LE(offset + 28);
    const extraLength = buf.readUInt16LE(offset + 30);
    const commentLength = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.toString("utf8", offset + 46, offset + 46 + nameLength);
    entries.push({
      name,
      data: () => {
        const localNameLength = buf.readUInt16LE(localOffset + 26);
        const localExtraLength = buf.readUInt16LE(localOffset + 28);
        const start = localOffset + 30 + localNameLength + localExtraLength;
        const raw = buf.subarray(start, start + compressedSize);
        if (method === 0) return Buffer.from(raw);
        if (method === 8) return inflateRawSync(raw);
        throw new Error(`Unsupported zip compression method ${method} for ${name}`);
      },
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** "10035-icon-service-App-Services.svg" → "app-services" */
export function autoId(fileName) {
  return fileName
    .replace(/\.svg$/i, "")
    .replace(/^\d+-icon-service-/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** "10035-icon-service-App-Services.svg" → "App Services" */
function titleFromFile(fileName) {
  return fileName
    .replace(/\.svg$/i, "")
    .replace(/^\d+-icon-service-/i, "")
    .replace(/[-_]+/g, " ")
    .trim();
}

function numericPrefix(fileName) {
  return /^(\d+)-icon-service-/i.exec(fileName)?.[1] ?? null;
}

async function loadZip(args) {
  if (args.zip) return readFile(args.zip);
  process.stderr.write(`Downloading ${args.url}\n`);
  const response = await fetch(args.url);
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const zip = readZip(await loadZip(args));

  /** @type {Map<string, { file: string, category: string, data: Buffer }>} */
  const sources = new Map();
  for (const entry of zip) {
    const parts = entry.name.split("/");
    const file = parts.at(-1);
    if (!file?.toLowerCase().endsWith(".svg")) continue;
    if (sources.has(file)) continue;
    const category = parts.length >= 2 ? parts.at(-2) : "other";
    sources.set(file, { file, category, data: entry.data() });
  }
  const byNumericPrefix = new Map();
  for (const file of sources.keys()) {
    const prefix = numericPrefix(file);
    if (prefix && !byNumericPrefix.has(prefix)) byNumericPrefix.set(prefix, file);
  }

  const iconsDir = path.join(PACK_DIR, "icons");
  await rm(iconsDir, { recursive: true, force: true });
  await mkdir(iconsDir, { recursive: true });

  /** @type {Map<string, string>} source file → written icon file */
  const written = new Map();
  const icons = [];
  const missing = [];

  for (const [id, wanted] of Object.entries(CURATED)) {
    let sourceFile = sources.has(wanted) ? wanted : null;
    if (!sourceFile) {
      const prefix = numericPrefix(wanted);
      sourceFile = prefix ? byNumericPrefix.get(prefix) ?? null : null;
    }
    if (!sourceFile) {
      missing.push(`${id} (${wanted})`);
      continue;
    }
    const source = sources.get(sourceFile);
    let file = written.get(sourceFile);
    if (!file) {
      file = `${id}.svg`;
      await writeFile(path.join(iconsDir, file), source.data);
      written.set(sourceFile, file);
    }
    icons.push({
      id,
      file,
      title: titleFromFile(sourceFile),
      category: source.category,
      aliases: [],
      curated: true,
    });
  }

  const curatedBySource = new Map();
  for (const icon of icons) {
    const sourceFile = [...written.entries()].find(([, f]) => f === icon.file)?.[0];
    if (sourceFile && !curatedBySource.has(sourceFile)) curatedBySource.set(sourceFile, icon);
  }

  const usedIds = new Set(icons.map((icon) => icon.id));
  for (const source of sources.values()) {
    const derived = autoId(source.file);
    const curated = curatedBySource.get(source.file);
    if (curated) {
      if (derived && derived !== curated.id && !curated.aliases.includes(derived)) curated.aliases.push(derived);
      continue;
    }
    let id = derived || `icon-${numericPrefix(source.file) ?? icons.length}`;
    while (usedIds.has(id)) id = `${id}-${numericPrefix(source.file) ?? "x"}`;
    usedIds.add(id);
    const file = `${id}.svg`;
    await writeFile(path.join(iconsDir, file), source.data);
    icons.push({ id, file, title: titleFromFile(source.file), category: source.category, aliases: [], curated: false });
  }

  icons.sort((a, b) => Number(b.curated) - Number(a.curated) || a.category.localeCompare(b.category) || a.id.localeCompare(b.id));
  const manifest = {
    provider: "azure",
    source: {
      name: "Microsoft Azure Architecture Icons",
      url: args.zip ? path.basename(args.zip) : args.url,
      terms: "https://learn.microsoft.com/azure/architecture/icons/#icon-terms",
    },
    icons,
  };
  await writeFile(path.join(PACK_DIR, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

  process.stdout.write(`Wrote ${written.size + icons.filter((i) => !i.curated).length} SVG files, ${icons.length} manifest entries (${icons.filter((i) => i.curated).length} curated).\n`);
  if (missing.length > 0) {
    process.stdout.write(`Curated icons not found in the package:\n  ${missing.join("\n  ")}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
