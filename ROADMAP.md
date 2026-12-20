# Roadmap

v1 delivers a general architecture agent with deep support for **Azure** through the first provider
pack. The items below are deferred; most of them come from the archiverge feature review and the v1
plan. The core engine is designed so that new provider packs plug in without core changes (see
[docs/provider-packs.md](docs/provider-packs.md)).

## Provider packs

- **AWS pack:** official AWS Architecture Icons, service vocabulary, AWS Well-Architected Framework
  pillar checks, landing-zone/Control Tower checks, AWS documentation MCP as research source.
  archiverge's AWS stencil table is a starting point for the service list.
- **Google Cloud pack:** Google Cloud icons, Architecture Framework checks, Google Cloud docs research.
- **Kubernetes pack:** Kubernetes icons, workload/namespace/cluster group types, CNCF/Kubernetes
  best-practice checks.
- **Third-party icons** for common SaaS (GitHub, Datadog, Terraform, ...) in the generic pack, with
  license review.

## Intake and collaboration

- Azure DevOps Boards work items as an intake source and write-back target.
- Design templates gallery (reference architectures as starting points).
- Multi-user review comments on canvas components.

## Analysis

- Region availability checks for the chosen services and SKUs.
- Cost estimate (Azure Retail Prices API) with per-component breakdown.
- STRIDE threat model from the diagram's trust boundaries and data flows.
- Adversarial (red-team) review by a second agent before approval.
- Policy-as-code checks beyond forbid/require terms (e.g. Azure Policy definitions).
- "What-if" comparisons between design alternatives.
- Drift overlay: compare the design with deployed resources (Azure Resource Graph).

## Known limitations

- **Edge routing.** The ported layout places nodes but leaves edge routing to draw.io's orthogonal
  style without port constraints or waypoints, so edges can pass through other nodes: for example an
  API → Key Vault edge crossing the nodes stacked below the API in the same column, or a
  client → Entra ID edge running through a compute column. Candidate improvements: port constraints
  (exit/entry sides per tier), generated waypoints around group boxes, or obstacle-aware routing.

## Diagram and canvas

- Nested groups (e.g. subscription → VNet → subnet) and C4 views (context, container, component).
- Multi-layer views (network, identity, data flow) of the same model.
- Animated request flows on the diagram.
- PDF (A4) and VSDX export; optional logo/watermark.
- `iconMode: drawio-lib` (reference draw.io library shapes instead of embedding data URIs) for smaller
  share links.
- Offline viewer fallback when `embed.diagrams.net` is unreachable.

## Delivery

- Infrastructure as code generation (Bicep and Terraform) from the approved model.
- Reference-architecture retrieval (RAG over Architecture Center) and long-term design memory.
