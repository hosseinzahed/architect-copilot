---
name: azure-architecture
description: Azure provider pack guidance for the architect agent - official Azure icon ids and service names, Azure group types, CAF naming, Cloud Adoption Framework landing-zone design areas, Well-Architected Framework pillar checklists and Microsoft Learn research topics. Use for any design that targets Azure.
---

# Azure architecture

The Azure pack gives the architect agent official icons, an Azure service vocabulary, Azure group
types and two frameworks: the **Azure Well-Architected Framework (WAF)** for pillar scoring and the
**Cloud Adoption Framework (CAF)** Ready-phase landing-zone design areas for platform alignment.

## Icons and services

- Set `provider: "azure"` and an exact `iconId` from the [icon catalog](references/icon-catalog.md)
  (generated from the pack; 130 curated ids plus 500+ searchable ones). Search with
  `architect_list_providers` and `query`, e.g. `{ "provider": "azure", "query": "private dns" }`.
- Use canonical names in `service` (`Azure Front Door`, `Microsoft Entra ID`, not `AFD` or `AAD`).
  A recognized name fills in a missing `iconId` and the default tier.
- Long tail: if no pack icon fits, draw.io's `azure2` library may have one: call the draw.io MCP
  `search_shapes` and set `iconUrl` to the returned `img/lib/azure2/...` path.

## Group types

| Type | Use |
|---|---|
| `management-group`, `subscription`, `landing-zone`, `resource-group` | Resource organization (show when it matters for the decision). |
| `vnet` | A virtual network around the services it protects (label = VNet name). |
| `subnet` | A subnet when segmentation is part of the decision. |

Groups are one level deep in v1; pick the boundary that matters most (usually `vnet`).

## Design defaults (deviate only with a reason)

- **Identity:** Microsoft Entra ID for users and operators; managed identities for workloads with
  least-privilege RBAC; no secrets in app settings.
- **Network:** public ingress only through Front Door Premium or Application Gateway with WAF; PaaS
  data services behind private endpoints with public network access disabled; connect the workload
  VNet to the platform hub (hub-spoke or Virtual WAN) when a landing zone exists.
- **Reliability:** zone-redundant SKUs for production compute and data; decide multi-region from the
  RTO/RPO answers; backups or geo-replication for every data store.
- **Operations:** Application Insights plus a Log Analytics workspace; deployments from GitHub Actions
  or Azure Pipelines with infrastructure as code (Bicep or Terraform).
- **Security posture:** Microsoft Defender for Cloud plans for the services used; Azure Policy for
  guardrails (often assigned by the platform team).
- **Cost:** consumption or autoscaling hosting where the load is variable; record SKUs in
  `properties.sku`; budgets in Cost Management.

Record these decisions in node `properties` (`sku`, `zones`, `redundancy`, `identity`,
`publicNetworkAccess`, `waf`, `name`, `region`) so the assessment can see them. Use
`identity: system-assigned` (or `user-assigned`) for managed identities, and set
`publicNetworkAccess: disabled` on PaaS data services even when they have a private endpoint. Front Door and
Application Gateway count as WAF protection only with `waf` (or `wafPolicy`) or a WAF SKU.

## Naming

When you set `properties.name`, follow the CAF abbreviations: `<abbr>-<workload>-<env>-<region>-<instance>`,
for example `app-orders-prod-weu-001`, `kv-orders-prod-weu`, `sqldb-orders-prod`. Storage accounts and
container registries have no hyphens (`stordersprod001`, `crordersprod`). See
[CAF design areas](references/caf-design-areas.md#naming).

## Frameworks in the assessment

`architect_assess` scores the WAF pillars and reports CAF design-area findings with evidence nodes and
Microsoft Learn links. Use [WAF checklist](references/waf-checklist.md) and
[CAF design areas](references/caf-design-areas.md) to explain and fix them.

## Research topics (Microsoft Learn)

Delegate 3-5 specific topics to `architect-copilot:architect-researcher`, for example:

- `Azure Architecture Center reference architecture for <workload, e.g. baseline zone-redundant web app>`
- `Azure Well-Architected Framework service guide for <main service>`
- `<data service> private endpoint and network security baseline`
- `<service> availability zones and disaster recovery`
- `Cloud Adoption Framework landing zone <design area> for <workload>`
- `<service> limits and SKUs for <scale requirement>`
