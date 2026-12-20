# Provider packs

Architect is a general architecture agent. Everything platform-specific (icons, service vocabulary,
group semantics, framework rules, research sources) lives in a **provider pack**, so adding AWS, GCP,
Kubernetes or another platform does not require changes to the core engine, the canvas or the agent
workflow.

v1 ships two packs:

| Pack | Contents |
|---|---|
| `azure` | 646 official Microsoft Azure Architecture Icons (130 curated ids), Azure service vocabulary with tiers and capabilities, group types (`vnet`, `subnet`, `resource-group`, `subscription`, `management-group`, `landing-zone`), Azure WAF pillar checks, CAF design-area checks and CAF naming, Microsoft Learn research hints. |
| `generic` | Original neutral icons (user, users, browser, mobile, device, internet, on-premises, database, queue, cache, api, storage, code-repository, service, container, function, gateway, identity, monitoring, external-system), generic group types (`zone`, `network`, `boundary`, `region`, `environment`, `on-premises`), provider-neutral tier and capability keywords. Always loaded last as the fallback. |

## The contract

A pack is a folder under
`plugins/architect-copilot/com.github.copilot/extensions/architect-canvas/lib/providers/<id>/` whose
`index.mjs` exports one `ProviderPack` object (JSDoc typedef in `lib/providers/registry.mjs`):

| Member | Required | Purpose |
|---|---|---|
| `id`, `displayName`, `description` | yes | Identity. `id` is what nodes put in `provider`. |
| `icons` | yes | `IconEntry[]`: `{ id, title, category, aliases?, curated?, file? }`. Curated ids are the stable vocabulary shown to the agent; the rest are searchable. |
| `loadIconSvg(icon)` | yes | Returns the SVG text for an icon (the registry turns it into a URL-encoded data URI). Load lazily. |
| `services` | yes | `ServiceEntry[]`: `{ name, aliases?, iconId?, tier, category, capabilities? }`. Feeds icon inference, tier inference, categories and capability-based checks. |
| `groupTypes` | yes | `{ type, label, network?, keywords?, fill, stroke }`. `keywords` let the fixer infer a type from a group's name; `network: true` keeps the group as one container. |
| `frameworks` | yes | `{ id, name, url, description }` (Azure: `waf`, `caf`). The framework with id `waf` (or the first one) names the pillar scores. |
| `research` | no | `{ mcpServer, tools, sources, topicHints }`, shown to the agent by `architect_list_providers`. |
| `matchesService(name)` | no | True when a service name belongs to the platform (Azure: `/^(azure|microsoft)\b/i`). Used to infer `provider` and to warn about platform services without icons. |
| `iconCapabilities` | no | `{ [iconId]: capabilityIds }` for icons that imply capabilities on their own (generic: `identity` → `identity`, `queue` → `messaging`). Services already contribute their capabilities to their icon. |
| `tierKeywords`, `capabilityKeywords`, `keywordIcons` | no | Keyword fallbacks for nodes without a known service (capability keywords also skip nodes whose explicit icon maps to capabilities). Use specific phrases (`api gateway`, `deployment pipeline`), not bare words that also name unrelated components. |
| `validate(diagram, ctx)` | no | Platform findings (`Finding[]`), for example CAF design areas. Return `[]` when the design has no nodes of this provider. |
| `pillarChecks(diagram, ctx)` | no | Framework pillar checks (`PillarCheck[]` with `pillar` = `reliability`, `security`, `cost`, `operations` or `performance`). A pillar's score is the share of its applicable checks that are satisfied, on a 0-5 scale. |

`ctx` is `{ registry, policies, platforms }`. Rules should reason through `ctx.registry`
(`capabilitiesOf`, `platformsOf`, `inferTier`, `isNetworkGroup`, `inferProvider`) and node `properties`
(`zones`, `redundancy`, `sku`, `identity`, `publicNetworkAccess`, `waf`, `name`, ...), and attach evidence
node ids and a documentation `reference` URL to every finding and check. Evaluate controls per node
(a store's own network access, a workload's own identity) rather than accepting any matching
component elsewhere in the design, and treat negative values (`disabled`, `none`, `false`) as absent
(`isAffirmative` in `lib/core/util.mjs`).

### Capabilities

Checks are written against provider-neutral **capabilities** (`lib/core/capabilities.mjs`):
`identity`, `workload-identity`, `secrets`, `observability`, `backup`, `disaster-recovery`,
`ingress-protection`, `web-application-firewall`, `entry-point`, `load-balancing`, `caching`, `messaging`, `serverless`,
`autoscale`, `ci-cd`, `private-networking`, `governance`, `threat-protection`, `cost-management`,
`data-store`. Map every service in a pack to the capabilities it provides; the generic security
baseline, the generic pillar model and the client-routing fixer then work for the platform with no
extra code.

### When a pack applies

`registry.activePacks(diagram, platforms)` returns the packs referenced by any node (`provider`, its
icon's pack, or a recognized `service`, see `registry.platformsOf(node)`) or listed in the design's
target platforms. An Azure service drawn with a generic icon still activates the Azure pack. Only active packs contribute
`validate` findings and pillar checks. If no active pack contributes pillar checks, the assessment
uses the generic pillar model.

## Adding a pack (example: AWS)

1. **Icons.** Check the terms of the official icon set (for AWS, the AWS Architecture Icons terms) and
   add a `NOTICE.md` next to the icons. Write `scripts/sync-aws-icons.mjs` modeled on
   `scripts/sync-azure-icons.mjs`: download the official package, copy the SVGs unmodified into
   `lib/providers/aws/icons/`, and generate `manifest.json` with curated ids.
2. **Services.** Create `lib/providers/aws/services.mjs` with canonical names, aliases, icon ids,
   tiers, categories and capabilities (`Amazon S3` → `storage`, `data-store`; `AWS Lambda` →
   `compute`, `serverless`, `autoscale`; and so on).
3. **Rules.** Create `lib/providers/aws/rules.mjs` with `pillarChecks` for the AWS Well-Architected
   Framework (reliability, security, cost optimization, operational excellence, performance
   efficiency; sustainability can be reported as findings) and platform checks (for example landing
   zone or Control Tower guardrails) as `validate`.
4. **Descriptor.** Export `awsPack` from `lib/providers/aws/index.mjs` with group types (`vpc`,
   `subnet`, `account`, `organizational-unit`, `availability-zone`), frameworks and research hints, and
   add it to `DEFAULT_PACKS` in `lib/providers/index.mjs` before `genericPack`.
5. **Research.** Add the platform's documentation MCP server to both agents' `mcp-servers`
   frontmatter, and extend the researcher's `tools:` allowlist (`<server>/*`) and its source
   instructions.
6. **Skill.** Add `skills/aws-architecture/` (an icon catalog reference generated from the manifest,
   framework checklists, naming) and reference it from the architect agent.
7. **Tests.** Add pack tests (service icon ids exist, capabilities are valid, rules fire with evidence)
   and keep the generic-only test green. Run `npm run check` and `npm run runtime-check`.

Nothing in `lib/core/`, `lib/app/`, the canvas page or the tool schemas needs to change.
