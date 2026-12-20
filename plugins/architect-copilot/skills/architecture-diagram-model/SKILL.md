---
name: architecture-diagram-model
description: Structural JSON contract for architect_render_diagram and architect_patch_diagram - nodes with tiers, providers and icon ids, connections, groups, properties, layout rules, refinement with patch operations and a pre-render checklist. Use before creating or changing any architecture diagram.
---

# Architecture diagram model

You describe architecture as **structural JSON only**: nodes, connections, groups and a few facts
per node. No colors, sizes, coordinates, styles or XML. The extension validates, repairs, lays out
(Sugiyama-style layered layout) and renders draw.io XML with each provider's official icons.

Ported and generalized from archiverge's `diagram-tool` guidance (MIT).

## Contract

```jsonc
{
  "title": "Orders platform",
  "nodes": [
    {
      "id": "api",                       // unique, stable across refinements (kebab-case)
      "label": "Orders API",             // at most 4 words
      "tier": "compute",                 // one of the 12 tiers below (required)
      "provider": "azure",               // provider pack id; omit for plain components
      "service": "Azure Container Apps", // canonical product name
      "iconId": "container-apps",        // exact id from the pack catalog
      "properties": { "sku": "Consumption", "zones": "1,2,3", "name": "ca-orders-prod-weu" }
    }
  ],
  "connections": [{ "from": "api", "to": "db", "label": "SQL" }],
  "groups": [{ "id": "spoke", "label": "spoke-vnet", "type": "vnet", "children": ["api", "db"] }]
}
```

### Nodes

- **`tier`** (required) controls the vertical band. See [tier guide](references/tier-guide.md).
- **`provider`** selects the icon pack. Call `architect_list_providers` to see the packs. v1 packs:
  `azure` (official Azure icons) and `generic` (user, users, browser, mobile, device, internet,
  on-premises, database, queue, cache, api, storage, code-repository, service, container, function,
  gateway, identity, monitoring, external-system).
- **`iconId`** must be an exact id from the pack. For Azure use the
  [azure-architecture](../azure-architecture/SKILL.md) catalog or `architect_list_providers` with
  `query`. A recognized `service` name fills a missing `iconId` automatically; an unknown `iconId` is
  dropped with a warning.
- **Platforms without a pack** (AWS, GCP, Kubernetes, SaaS): set `service` to the product name and
  either `provider: "generic"` with a matching generic `iconId`, or no icon (a category-colored box is
  drawn). If an official shape exists in draw.io's libraries, find it with the draw.io MCP
  `search_shapes` tool and set `iconUrl` to the returned `img/lib/...` path. Never use other URLs.
- **`properties`** (strings only) record decisions the assessment can see: `name`, `sku`, `region`,
  `zones`, `redundancy`, `identity` (for example `system-assigned`), `publicNetworkAccess`
  (`disabled`), `waf` (WAF policy mode on a gateway or Front Door, for example `Prevention`),
  `autoscale`, `backup`, `notes`. Only set what you decided; don't pad. Values such as `disabled`,
  `none` or `false` record that a control is absent.
- One node per service instance. Don't merge "API + DB" into one node; don't split one app into
  route nodes.

### Connections

- Direction is the request or data flow: `from` calls or writes to `to`.
- Labels are optional and short (at most 3 words): `HTTPS`, `Events`, `Secrets`, `CI/CD`.
- No bidirectional edges; one direction is usually enough.
- Clients reach public apps through an edge service (gateway, WAF, CDN, load balancer); the fixer
  reroutes direct client-to-app edges when an entry-point service exists.

### Groups

- Use groups for **network and trust boundaries** and for **resource organization**: one level, a node
  in at most one group, 2-5 groups per diagram, no single-child groups unless it is a real boundary.
- `type` comes from the pack vocabulary (`architect_list_providers` lists it). Generic: `zone`,
  `network`, `boundary`, `region`, `environment`, `on-premises`. Azure adds `vnet`, `subnet`,
  `resource-group`, `subscription`, `management-group`, `landing-zone`.
- Show a virtual network as a group (type `vnet`, label = VNet name) containing the protected
  services, not as a standalone node, unless the network itself is the subject.

### Source control

Every cloud design includes exactly one source-control node wired into deployment, for example
`{ "id": "repo", "label": "GitHub", "service": "GitHub", "provider": "generic", "iconId": "code-repository", "tier": "devops" }`
with a `CI/CD` edge to the deployable compute. Use Azure DevOps (`iconId: "devops"`) when the user
prefers it.

## Layout rules (you control cleanliness)

- **Order `nodes` along the main flow:** caller → edge → compute → integration → backend → data;
  list supporting nodes (security, monitoring, devops) after the node they support.
- **Valid tier on every node.** Application tiers render on top, then data/storage, then security,
  then operations (monitoring, observability, devops, support).
- **Avoid tier-skipping edges** unless the path is real; prefer fewer, meaningful edges.
- **At most ~25 nodes.** Split detail into a second design if needed.

## Rendering and refinement

- First design or deliberate rebuild: `architect_render_diagram` with the full diagram.
- Every later change: `architect_get_state` (read `version` and `userEdits`), then
  `architect_patch_diagram` with `baseVersion` and only the operations needed:
  `add_node`, `remove_node`, `update_node`, `add_connection`, `remove_connection`,
  `update_connection`, `add_group`, `remove_group`, `update_group`.
  - `update_node`: `{ "op": "update_node", "id": "db", "node": { "label": "Orders DB", "service": "Azure Cosmos DB", "iconId": "cosmos-db" } }`
    (set a field to `null` to clear it).
  - Connections are addressed by `index` (position in `connections`) or by `{ from, to, label }`.
  - Replacing a component: update the node in place (keep its id) and fix neighbors, labels, groups,
    identity, networking and monitoring that the swap affects.
  - No-op patches are rejected; a stale `baseVersion` returns a conflict (re-read and retry).
- Positions of unchanged nodes are preserved across patches, including positions the user dragged.
- `architect_fix_diagram` repairs structure and recomputes the layout (it resets user positions).

## Checklist before rendering

- [ ] Unique ids; labels at most 4 words; a valid tier on every node.
- [ ] Nodes ordered along the flow; supporting nodes next to what they support.
- [ ] Platform services have `provider` + exact `iconId` (or `service` names the pack recognizes).
- [ ] Non-platform components use generic icons or none; no invented icon ids or URLs.
- [ ] Every connection references existing ids; no self-loops or duplicates.
- [ ] Groups: valid `type`, existing children, a node in at most one group.
- [ ] Exactly one source-control node with a CI/CD edge.
- [ ] Enabled governance policies are respected.
- [ ] Decisions that matter for reliability, security and cost are captured in `properties`.

More: [worked examples](references/examples.md).
