# Cloud Adoption Framework: landing-zone design areas

The assessment checks the Azure parts of a design against the CAF Ready-phase design areas. Workload
teams usually inherit platform decisions (hub network, policies, central logging) from an **Azure
landing zone**; ask whether one exists and state what the workload relies on.

Overview: https://learn.microsoft.com/azure/cloud-adoption-framework/ready/landing-zone/design-areas

| Check id | Design area | What the check looks for | Typical fix |
|---|---|---|---|
| `caf-identity` | [Identity and access management](https://learn.microsoft.com/azure/cloud-adoption-framework/ready/landing-zone/design-area/identity-access) | An identity provider (Entra ID). | Add Entra ID; managed identities for workloads; RBAC with groups. |
| `caf-network` | [Network topology and connectivity](https://learn.microsoft.com/azure/cloud-adoption-framework/ready/landing-zone/design-area/network-topology-and-connectivity) | A `vnet`/`subnet` group or private endpoints around compute and data. | Group protected services in a VNet; private endpoints and Private DNS zones; peer to the hub. |
| `caf-resource-org` | [Resource organization](https://learn.microsoft.com/azure/cloud-adoption-framework/ready/landing-zone/design-area/resource-org) | Subscription, resource-group or landing-zone groups (info only). | State the landing-zone subscription, resource groups and tagging standard. |
| `caf-naming` | [Resource abbreviations](https://learn.microsoft.com/azure/cloud-adoption-framework/ready/azure-best-practices/resource-abbreviations) | `properties.name` uses the CAF prefix for the service. | Rename with the abbreviation prefix. |
| `caf-governance` | [Governance](https://learn.microsoft.com/azure/cloud-adoption-framework/ready/landing-zone/design-area/governance) | Azure Policy or team policies (info only). | Allowed regions/SKUs, required tags, deny public endpoints. |
| `caf-management` | [Management](https://learn.microsoft.com/azure/cloud-adoption-framework/ready/landing-zone/design-area/management) | Monitoring (Azure Monitor, Log Analytics, App Insights). | Central Log Analytics workspace, diagnostic settings, alerts. |
| `caf-security` | [Security](https://learn.microsoft.com/azure/cloud-adoption-framework/ready/landing-zone/design-area/security) | Defender for Cloud or Sentinel (info only). | Enable Defender plans; connect to Sentinel. |
| `caf-bcdr` | [BCDR](https://learn.microsoft.com/azure/cloud-adoption-framework/ready/landing-zone/design-area/management-business-continuity-disaster-recovery) | Backup/Site Recovery, or redundancy/backup properties on every data store. | Define RTO/RPO; backups, geo-replication, restore tests. |
| `caf-automation` | [Platform automation and DevOps](https://learn.microsoft.com/azure/cloud-adoption-framework/ready/landing-zone/design-area/platform-automation-devops) | Source control and CI/CD. | GitHub or Azure DevOps pipelines with IaC. |

## Naming

Pattern: `<abbreviation>-<workload>-<environment>-<region>-<instance>`. Common abbreviations:

| Service | Prefix | Service | Prefix |
|---|---|---|---|
| App Service (web app) | `app` | Function app | `func` |
| Container Apps | `ca` | AKS cluster | `aks` |
| Virtual machine | `vm` | VM scale set | `vmss` |
| Front Door | `afd` | Application Gateway | `agw` |
| API Management | `apim` | Azure Firewall | `afw` |
| Virtual network | `vnet` | Subnet | `snet` |
| Private endpoint | `pep` | Public IP | `pip` |
| SQL database | `sqldb` | SQL Managed Instance | `sqlmi` |
| Cosmos DB | `cosmos` | PostgreSQL | `psql` |
| Azure Cache for Redis | `redis` | Key Vault | `kv` |
| Service Bus namespace | `sbns` | Event Hubs namespace | `evhns` |
| Event Grid topic | `evgt` | Logic app | `logic` |
| Log Analytics workspace | `log` | Application Insights | `appi` |
| Azure OpenAI | `oai` | AI Search | `srch` |
| Storage account | `st` (no hyphens, 3-24 lowercase letters/digits) | Container registry | `cr` (no hyphens) |
| Resource group | `rg` | Managed identity | `id` |
