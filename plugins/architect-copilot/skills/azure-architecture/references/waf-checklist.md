# Azure Well-Architected Framework checklist

`architect_assess` scores each pillar 0-5 as the share of applicable checks the design satisfies. The
checks are deterministic heuristics over services, groups and node `properties`; use research to add
the nuance. Overview: https://learn.microsoft.com/azure/well-architected/

## Reliability — https://learn.microsoft.com/azure/well-architected/reliability/

| Check id | Satisfied when | How to satisfy |
|---|---|---|
| `waf-rel-redundancy` | Every data store (or compute, when there is no data) declares `zones`/`redundancy` with a positive value (`disabled`, `none`, `false` don't count), or nodes span 2+ regions. | Zone-redundant SKUs; record `properties.zones` / `redundancy`; multi-region if RTO/RPO require it. |
| `waf-rel-load-balancing` | A load-balancing service fronts compute. | Front Door, Application Gateway, Load Balancer or Traffic Manager with health probes. |
| `waf-rel-decoupling` | With 2+ compute nodes, a messaging service exists. | Service Bus, Event Hubs, Event Grid or Storage queues. |
| `waf-rel-backup` | Backup/Site Recovery exists, or every data store declares `backup`/geo-replication. | Azure Backup, PITR, geo-replication; define RTO/RPO. |

## Security — https://learn.microsoft.com/azure/well-architected/security/

| Check id | Satisfied when | How to satisfy |
|---|---|---|
| `waf-sec-identity` | An identity provider exists. | Microsoft Entra ID with Conditional Access. |
| `waf-sec-workload-identity` | Every compute node that reaches data or secrets declares a managed identity (`properties.identity`: `system-assigned` or `user-assigned`, or `properties.managedIdentity`) or is connected to a Managed Identity node. A service principal with a secret does not count. | Managed identities + RBAC. |
| `waf-sec-secrets` | A vault exists. | Azure Key Vault with RBAC and private endpoint. |
| `waf-sec-edge` | A WAF protects public ingress: a WAF policy node, or Front Door / Application Gateway with `properties.waf` (or `wafPolicy`) or a WAF SKU such as `WAF_v2`. Azure Firewall and DDoS Protection don't count. | Front Door Premium or Application Gateway WAF policy. |
| `waf-sec-network` | Each PaaS data store declares `publicNetworkAccess: disabled` (a private endpoint alone leaves the public endpoint on). VNet-injected services (SQL Managed Instance, SQL on VMs, Managed Cassandra, NetApp Files) may instead sit in a VNet group. | Private endpoints, disable public access. |
| `waf-sec-posture` | Defender for Cloud or Sentinel exists. | Enable Defender plans (or confirm the platform does). |

## Cost optimization — https://learn.microsoft.com/azure/well-architected/cost-optimization/

| Check id | Satisfied when | How to satisfy |
|---|---|---|
| `waf-cost-elastic` | Compute is serverless or autoscaling. | Functions, Container Apps, App Service autoscale, AKS autoscaler. |
| `waf-cost-sizing` | Every compute and data node declares `sku`/`tier`/`size`. | Record the chosen SKU and why. |
| `waf-cost-visibility` | Cost Management or Advisor is part of the design. | Budgets and alerts per resource group. |

## Operational excellence — https://learn.microsoft.com/azure/well-architected/operational-excellence/

| Check id | Satisfied when | How to satisfy |
|---|---|---|
| `waf-ops-monitoring` | Azure Monitor, Application Insights or Log Analytics exists. | Diagnostics to Log Analytics; App Insights instrumentation; alerts. |
| `waf-ops-cicd` | Source control / CI/CD exists. | GitHub Actions or Azure Pipelines with IaC. |

## Performance efficiency — https://learn.microsoft.com/azure/well-architected/performance-efficiency/

| Check id | Satisfied when | How to satisfy |
|---|---|---|
| `waf-perf-scale` | Compute autoscales (autoscaling platform, or `properties.autoscale` on a compute node). | Autoscale rules on load metrics. |
| `waf-perf-caching` | With data stores, a cache or CDN exists. | Azure Cache for Redis, Front Door/CDN caching. |

Scores are heuristics: a 5/5 means the structural signals are present, not that the workload is
well-architected. Explain trade-offs (for example "single region accepted because RTO is 24 hours")
in `design.md` rather than adding components only to raise a score.
