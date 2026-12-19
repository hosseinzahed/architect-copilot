# Plan: architect-copilot plugin (v1)

## Problem & approach

Build a GitHub Copilot plugin (primarily for the GitHub Copilot app) that ships a **general-purpose architecture agent**. The agent takes a prompt or a GitHub issue, asks clarifying questions **in a custom canvas**, researches authoritative docs, applies the target platform's best-practice frameworks, and draws the architecture in **draw.io format with the platform's official icons** on the canvas. The user and agent interact bidirectionally through that canvas, and approved designs are written back to the issue.

The **first phase focuses on Azure**. Its research source is Microsoft Learn (MCP), its frameworks are **CAF + WAF**, and it uses the official Azure SVG icons. Everything platform-specific lives in a **provider pack**, and the agent, workflow, canvas, model, layout, patching, fixing, sequence generation and generic checks are provider-agnostic. AWS, GCP, Kubernetes and others can later be added as packs without touching the core.

Approach: port the proven, deterministic parts of **archiverge** into a dependency-free canvas extension, split into a provider-agnostic core and an Azure pack. Those parts are: structural diagram JSON → tier layout → draw.io XML with official icons, patch refinement, diagram fix, validation, WAF scoring and Mermaid sequence diagrams. Replace archiverge's app shell (Electron, auth, SQLite, streaming, model selector) with the Copilot app's native capabilities.

### Confirmed decisions (from user)

| Topic | Decision |
|---|---|
| Agent scope | **General architecture agent**; v1 ships only the **Azure provider pack**. A platform without a pack still gets a design with generic shapes and the generic checks, and the agent states that deep support is Azure-only for now |
| Backlog intake | GitHub Issues only (Azure DevOps Boards → roadmap) |
| Clarifying questions | Rendered as a form **in the canvas**; answers flow back into chat |
| Diagram engine | **Deterministic**: agent emits structural JSON; extension lays out + renders draw.io XML. draw.io MCP is used for icon lookup (long tail) and "open/share in draw.io" |
| Icons | Each provider pack **bundles its official icon set**, embedded as URL-encoded SVG data URIs (self-contained `.drawio`, offline-capable). v1: official Microsoft Azure Architecture Icons, plus a small generic set (user, on-prem, generic service/database/queue, external system) |
| Artifacts | Committed in the repo under `docs/architecture/<slug>/` |
| v1 scope | Generic validation; Azure pack (WAF assessment, CAF alignment checks); patch refinement; layout fix; design doc (ADR-style, cited); Mermaid sequence; governance policies; export (PNG/SVG/.drawio); write-back to issue |
| Deferred | AWS/GCP/Kubernetes provider packs (icons, frameworks, research MCPs), region availability, cost estimate, STRIDE threat model, adversarial review → recorded in `ROADMAP.md` |

---

## Feature extraction from archiverge

Legend: **Adopt** = port largely as-is · **Adapt** = keep the idea, change implementation · **Defer** = roadmap · **Drop** = covered by the Copilot app or not relevant.

| # | archiverge feature (source) | Decision | Mapping in plugin |
|---|---|---|---|
| F1 | Clarify-first: 2–5 questions on scale, compliance, compute, budget, HA/DR; choice / multi-choice / text inputs (`thinking-clarify` skill, `adaptiveCard.ts`, `CLARIFICATION_SCHEMA`) | Adopt | Canvas action `ask_questions` + Questions tab form; submit → `session.send` |
| F2 | Staged workflow / tool gating: clarify → research + design → refinement (`toolDefs.getToolsForMode`) | Adapt | Encoded as workflow stages in `architect.agent.md` plus design `status` in `model.json`; tools refuse invalid stage transitions where cheap (e.g., patch without a diagram) |
| F3 | Microsoft Learn research sub-agent: 3/4/5 topics by complexity, parallel child sessions, light model, 100–150 words with at least 2 inline citations, 45 s timeout, raw MCP output kept out of parent context (`research.ts`, `research-child`, `mcpConfig.ts`) | Adapt | Provider-agnostic `architect-researcher` plugin agent. Each provider pack declares its research sources; Azure uses the Learn MCP. The main agent delegates topics in parallel |
| F4 | Structural diagram contract: `title/nodes/connections/groups`, 12 tiers, kebab-case `iconId`, flow-ordered nodes, ≤25 nodes, VNet groups, mandatory source-control node (`diagram-tool` SKILL, `tier-guide.md`, `examples.md`, `DIAGRAM_SCHEMA`) | Adapt | Generic `architecture-diagram-model` skill + `architect_render_diagram` schema. Nodes gain a `provider` field (`azure`, `generic`, later `aws`/`gcp`/`k8s`) so `iconId` is resolved per pack. Optional `properties` and network/organization group types. Azure icon catalog lives in the Azure skill |
| F5 | Deterministic Sugiyama-style tier layout + styled mxGraph XML (`drawioGenerator.ts` `computeLayout` / `withLayoutMetadata` / `generateDrawioXml`) | Adopt (port) | Provider-agnostic `lib/core/layout.mjs`, `lib/core/drawio.mjs`; icon resolution delegated to the provider registry |
| F6 | Official Azure icon registry (~130 iconIds → official SVG files); URL-encoded data URIs because base64 `;` breaks draw.io style parsing (`ICON_REGISTRY`, `azureIcons.ts`, 321 SVGs) | Adapt | Provider pack icon set: `providers/azure/icons/*.svg` + `manifest.json` from an icon-sync script. Plus a `generic` pack (user, on-prem, service, database, queue, external system) used for any provider without a pack |
| F7 | Patch refinement: 9 ops (add/remove/update node, connection, group), no-op rejection, `baseVersionNumber`, change summary (`+ X`, `A -> B`), layout preserved for unchanged nodes (`applyDiagramPatch`, `summarizePatchOperations`, `thinking-refinement`) | Adopt | `lib/core/patch.mjs` + `architect_patch_diagram` tool |
| F8 | Deterministic diagram fix: ID dedupe, tier inference, dangling/self/duplicate edges, route clients through edge services, VNet group marking, layout reset (`diagramFix.ts`, `fix` skill) | Adopt | `lib/core/fix.mjs` + `architect_fix_diagram` tool (also auto-run after render); tier-inference keywords contributed by provider packs |
| F9 | Deterministic validation: schema, icon mapping, security baseline (identity, secrets, observability, backup, ingress), policies (`architectureValidation.ts`) | Adopt + split | Core: schema, generic security baseline, policies (`lib/core/validate.mjs`). Pack: icon/service mapping and platform rules (Azure: CAF checks) |
| F10 | WAF pillar scoring (heuristic service-presence scoring, 0–5 stars) (`evaluateWaf`) | Adapt | Generic pillar model (reliability, security, cost, operational excellence, performance), common to Azure/AWS/GCP frameworks. Packs contribute evidence rules; Azure pack = Azure WAF. The agent adds cited narrative |
| F11 | Explanation (6 sections) and assessment (5 sections) outputs (`explain`, `assess` skills) | Adapt | `design.md` (ADR-style design doc) + `assessment.md` |
| F12 | Deterministic Mermaid sequence from the graph: BFS ranking, ≤10 participants, sanitization, validation, fallback (`mermaid.ts`) | Adopt | `lib/core/sequence.mjs` + `architect_sequence` tool → `sequence.md` |
| F13 | Governance policies (category + rule + enabled) injected as constraints and listed in validation (`PoliciesTab`, `validatePolicies`) | Adopt | Repo file `docs/architecture/policies.json`, Policies tab in canvas, included in assessment |
| F14 | Embedded draw.io canvas: edit/view modes, `embed.diagrams.net` JSON protocol, zoom/fit, flow animation, dark mode, `libs=azure` (`CanvasPane`, `useDrawioMessage`) | Adopt | Canvas Diagram tab (nested draw.io iframe inside the loopback page) |
| F15 | Versioning + version selector (`VersionSelector`, diagram versions) | Adapt | Session-workspace snapshots per version + git history for committed state |
| F16 | Exports: PNG, PDF (A4), `.drawio`, `.vsdx`, logo watermark (`exports`, `formatA4`, `vsdxExport`) | Adapt | v1: PNG, SVG, `.drawio`, `.drawio.svg` (editable SVG that renders on GitHub). PDF/VSDX → roadmap; no watermark |
| F17 | Artifact panel + summary report (`ArtifactPanel`, `markdownReportExport`) | Adapt | Canvas tabs (Diagram, Questions, Assessment, Design, Sequence, Policies) |
| F18 | Click-to-explain on a node (opus idea 2.1) | Adopt (light) | Node selection in canvas → "Explain" / "Replace with…" buttons send prompts |
| F19 | Self-healing: re-iterate when assessment fails (opus idea 3.5) | Adopt (bounded) | Agent runs one patch pass for `fail` findings before presenting |
| F20 | Templates gallery, custom instructions tab | Drop / Defer | Instructions covered by repo `copilot-instructions.md`; templates → roadmap |
| F21 | Streaming chunks, token usage, compression, reasoning trace, model selector, GitHub Device Flow, SQLite, conversation management, titles, packaging | Drop | Provided by the Copilot app/runtime |
| F22 | IaC (Bicep/Terraform), AWS/GCP/Kubernetes provider packs (archiverge's AWS/GCP stencils are a starting point), region availability, cost, STRIDE, adversarial review, memory, reference-architecture RAG, what-if, animated flow, multi-layer views, drift overlay, nested groups | Defer | `ROADMAP.md` (the core is designed so packs plug in without core changes) |

---

## Target architecture

```mermaid
flowchart LR
    User((User)) -- prompt or #issue --> Agent["architect agent<br/>(general, provider-aware)"]
    Agent -- "delegate topics" --> Researcher["architect-researcher<br/>(pack research sources;<br/>v1: Microsoft Learn MCP)"]
    Agent -- "architect_* tools" --> Ext["architect-canvas extension"]
    Agent -- "open_canvas / invoke_canvas_action" --> Ext
    Agent -. "icon lookup / share link" .-> DrawioMCP["draw.io MCP"]
    Agent -- "gh / GitHub MCP" --> GitHub[(Issue / PR)]
    subgraph Ext["architect-canvas extension"]
        Core["Core engine<br/>model, layout, drawio, patch,<br/>fix, sequence, generic checks"]
        Packs["Provider packs<br/>v1: azure + generic"]
        Core --> Packs
    end
    Ext -- "SSE state push" --> Canvas["Canvas page<br/>(tabs + nested draw.io editor)"]
    Canvas -- "POST: answers, edits, buttons" --> Ext
    Ext -- "ctx.session.send(prompt)" --> Agent
    Ext <--> Repo[("docs/architecture/<slug>/")]
```

### Provider pack contract

Each pack is one folder exporting a single descriptor, so a new platform plugs in without changes to the core:

| Member | Purpose | Azure pack (v1) |
|---|---|---|
| `id`, `displayName` | Identity (`azure`) | Azure |
| `icons` | `manifest.json` (iconId → SVG file, aliases, category, draw.io library path) + SVGs | Official Azure Architecture Icons |
| `services` | Canonical service vocabulary + default tier and category per service (feeds fix tier-inference and validation) | Ported from `azureServices.ts` and the tier guide |
| `rules` | Validation rules (icon mapping, platform baseline) and **framework** rules contributed to the generic pillar model | Azure WAF pillar rules + CAF design-area checks |
| `groupTypes` | Platform group semantics and styles | `vnet`, `subnet`, `subscription`, `resource-group`, `region`, `landing-zone` |
| `research` | Research-source hints for the researcher (MCP server, topic templates) | Microsoft Learn MCP, Azure Architecture Center, WAF service guides, CAF |
| `skill` | Companion skill with icon catalog and framework guidance | `azure-architecture` |

The `generic` pack provides fallback icons and generic group types (`zone`, `network`, `boundary`) for components and platforms that have no pack yet.

### Plugin layout (under `plugins/architect-copilot/`)

```text
plugin.json
skills/
  architecture-diagram-model/ SKILL.md + references/ (generic contract, tier guide, examples, provider field rules)
  architecture-review/        SKILL.md (generic pillar review method, findings format)
  azure-architecture/         SKILL.md + references/ (Azure icon catalog generated from the manifest, CAF design areas, WAF pillar checklists)
  architecture-design-doc/    SKILL.md (ADR-style template, citation rules)
  github-issue-intake/        SKILL.md (requirements extraction from issues)
  publish-architecture/       SKILL.md (export, branch, PR, issue comment flow)
com.github.copilot/
  agents/
    architect.agent.md               main agent (general, provider-aware workflow, guardrails, MCP servers)
    architect-researcher.agent.md    research sub-agent (v1 source: Microsoft Learn MCP)
  extensions/architect-canvas/
    extension.json            declares canvas `architect` + `architect_*` tools (dormant until used)
    extension.mjs             wiring only
    lib/core/                 model, layout, drawio, patch, fix, validate, pillars, sequence, sync
    lib/providers/            registry.mjs, generic/ (icons + rules), azure/ (manifest, icons/*.svg, services, rules, caf, NOTICE)
    lib/app/                  store, server, tools, canvas actions
    web/                      index.html, app.js, styles.css, vendor/ (markdown + mermaid renderers)
```

Repo tooling (not shipped): `package.json` (dev only), `scripts/sync-azure-icons.mjs` (one sync script per pack), `test/`, `jsconfig.json`, `.github/workflows/ci.yml`, `ROADMAP.md`, `docs/provider-packs.md` (how to add a pack).

### Agent-facing tools (extension `tools`, globally unique `architect_` prefix)

All tools take `slug` (design ID = folder name). They are deterministic and return compact JSON + a markdown summary. They push state to any open canvas showing that design.

| Tool | Purpose |
|---|---|
| `architect_create_design` | Create `docs/architecture/<slug>/`, initialize `model.json` with source (issue/prompt), target platform(s), requirements and status |
| `architect_get_state` | Current model, status, clarification answers, **user edits since the agent's last version** (diff), policies |
| `architect_render_diagram` | Validate → fix → layout → write `architecture.drawio` + `model.json`; returns validation summary and the new version |
| `architect_patch_diagram` | Apply patch ops with `baseVersion` optimistic concurrency (conflict if the user edited) and return the change summary |
| `architect_fix_diagram` | Deterministic repair + fresh layout |
| `architect_assess` | Generic validation + pillar assessment with rules from the active packs (Azure: WAF + CAF) + policies → findings JSON, writes `assessment.md` |
| `architect_sequence` | Mermaid sequence → `sequence.md` |
| `architect_list_designs` | Enumerate designs in the repo (resume work) |
| `architect_list_providers` | Available provider packs, their icon catalogs (filterable) and frameworks, so the agent knows what deep support exists |

### Canvas `architect` (input: `{ slug }`) and its actions (UI-centric)

| Action | Purpose |
|---|---|
| `ask_questions` | Render 2–5 questions (choice / multi-choice / text, required validation). Returns immediately; the agent ends its turn and waits |
| `show` | Focus a design and tab (diagram, questions, assessment, design, sequence, policies) |
| `highlight_nodes` | Highlight nodes tied to findings |
| `get_selection` | Return nodes the user selected in the editor |
| `export` | Export `png`, `svg` or `xmlsvg` (writes `architecture.drawio.svg`) through the draw.io editor and return file paths |

User-initiated canvas controls (iframe → loopback POST → extension):

- Submit answers.
- Save edits from the draw.io editor (debounced). The extension syncs them back into the model so `get_state` can report the diff.
- Node actions: "Explain" and "Replace with…".
- Approve, Request changes (free text), Re-assess, Fix layout, Generate sequence.
- Publish to issue, and Open in draw.io.
- Edit policies.

Anything that needs agent reasoning becomes a `ctx.session.send({ prompt })` with a structured, clearly attributed message (for example `[Canvas] Clarification answers for <slug>: …`).

### Persisted artifacts (`docs/architecture/<slug>/`)

| File | Content |
|---|---|
| `model.json` | `schemaVersion`, `slug`, title, source (issue repo#number/url or prompt), target platforms (e.g. `["azure"]`), status (`draft`/`clarifying`/`designed`/`approved`/`published`), `version`, requirements, clarifications, diagram (nodes with `provider`/`iconId`, connections, groups, layout), citations |
| `architecture.drawio` | Uncompressed mxGraph XML with embedded icons; cells wrapped in `<object>` carrying `nodeId/provider/service/iconId/tier` for round-trip |
| `architecture.drawio.svg` | Editable SVG export (renders in GitHub, opens in draw.io); written by `export` |
| `design.md` | ADR-style design doc: context, requirements, clarifications, decision, components and rationale, platform framework alignment (Azure: CAF), pillar assessment table (Azure: WAF), risks and tradeoffs, sequence link, references |
| `assessment.md` / `sequence.md` | Generated reports |

Also: `docs/architecture/policies.json` (team-shared governance rules). Version snapshots go in `session.workspacePath/architect/<slug>/versions/vN.json`, which feeds the canvas version selector and undo.

### Agent workflow (`architect.agent.md`)

1. **Intake.** The input is a prompt, or an issue `#N` or URL. Read the issue (title, body, labels, comments) with gh or the GitHub MCP. Extract functional and non-functional requirements and the **target platform**. If the platform is unspecified, ask about it in step 2. If it has no provider pack yet, proceed with generic shapes and checks and say that deep support is Azure-only in v1. Then call `architect_create_design`, `open_canvas`, and the `show` action.
2. **Clarify (only if gaps remain).** Look for gaps in target platform, scale, availability and RTO/RPO, regions and data residency, compliance, identity, network exposure, budget, and existing platform foundations (Azure: landing zone). Use `ask_questions` with 2–5 questions, then **end the turn**. Answers arrive as a canvas message.
3. **Research.** Delegate 3–5 topics to `architect-researcher` in parallel, using the pack's research sources. For Azure: Architecture Center reference architectures, WAF service guides, and CAF landing-zone design areas. Keep the citations.
4. **Design.** Emit structural JSON (with `provider` and `iconId` from `architect_list_providers` / the pack skill) that honors policies and the platform frameworks, then call `architect_render_diagram`.
5. **Assess and self-heal.** Run `architect_assess`. If there are `fail` findings, run one patch pass and then re-assess.
6. **Document.** Write `design.md`, with citations. Run `architect_sequence` when flows are non-trivial.
7. **Iterate.** On chat feedback or canvas edits, call `architect_get_state` and then `architect_patch_diagram`. Explain and replace nodes on request.
8. **Publish (only on explicit approval or the Publish button).** Export `.drawio.svg`, create a branch, commit, and open a PR with "Relates to #N". Then comment on the issue with a summary, the pillar assessment table, and links. Never commit or push without explicit user intent.

### MCP servers

- **Microsoft Learn** (Azure pack research source): `https://learn.microsoft.com/api/mcp` (streamable HTTP). Tools: `microsoft_docs_search`, `microsoft_docs_fetch`, `microsoft_code_sample_search`.
- **draw.io** (provider-agnostic): `https://mcp.draw.io/mcp`. Tools: `search_shapes` (long-tail icons for any provider, e.g. `img/lib/azure2/...`), `create_diagram` (share/preview), `get_drawio_reference`.
- Future packs add their own research MCP servers (for example AWS documentation or Google Cloud docs) without changing the core.
- Preferred configuration is **agent-scoped** `mcp-servers` frontmatter, so other sessions aren't affected. The fallback is a plugin-root `mcp.json` with the Agent Plugins `$schema` (`https://agent-plugins.org/schemas/1.0.0/mcp.schema.json`, `type: "streamable-http"`). Spike S2 decides between them.

---

## Phases and todos

Todos are tracked in SQL (`todos` / `todo_deps`); IDs are shown in brackets.

### Phase 0: Foundations and spikes
- [dev-tooling] Repo dev tooling: root `package.json` (dev only: `test` = `node --test`, `typecheck` = `tsc --noEmit` over JSDoc `// @ts-check` `.mjs`), `jsconfig.json`, `test/` layout, and a CI workflow running tests and typecheck.
- [spike-canvas-drawio] Spike S1: a minimal canvas whose loopback page (CSP `frame-src https://embed.diagrams.net`) nests the draw.io editor. Load XML with a data-URI Azure icon. Confirm the init/load/save/export JSON protocol, theme/dark mode, and reload or rehydrate behavior. Record findings; the fallback is a read-only viewer.
- [spike-agent-mcp] Spike S2: a minimal `architect.agent.md` in the plugin with `mcp-servers` (Learn + draw.io over HTTP). Confirm that the app loads them and that tool names resolve, that the agent can invoke a plugin sub-agent (`architect-researcher`), and that canvas tools stay available to the custom agent. Decide between agent-scoped MCP and plugin `mcp.json`.

### Phase 1: Deterministic engine (pure modules with unit tests ported from archiverge)
- [provider-registry] Provider pack contract and registry (`lib/providers/registry.mjs`): descriptor shape (id, icons manifest, services, rules, groupTypes, research hints), lookup by `provider` + `iconId` and by service name/alias, and a `generic` pack with fallback icons and group types. Document it in `docs/provider-packs.md`.
- [icons-sync] Azure pack icons: `scripts/sync-azure-icons.mjs` downloads the official Azure Architecture Icons package and copies the SVGs into `lib/providers/azure/icons/`. It generates `manifest.json` with iconId, aliases, category, file, and draw.io `azure2` path, seeded from archiverge's `ICON_REGISTRY` (~130 ids), and adds a NOTICE with Microsoft's icon terms.
- [model-schema] Model types (JSDoc) and JSON Schemas for diagram and patch (port of `DIAGRAM_SCHEMA`/`PATCH_SCHEMA`), plus normalization (`cleanNode`/`cleanConnection`/`cleanGroup`). Extend nodes with `provider` (default inferred from `iconId`/service via the registry) and optional `properties` (name, sku, region). Group `type` is validated against the generic + active pack group types (single level).
- [layout-engine] Port `computeLayout` and `withLayoutMetadata` (tiers, flow-ordered layering, group clusters, preserved positions) to `lib/core/` and port their tests. No provider-specific logic.
- [xml-generator] Port `generateDrawioXml` to `lib/core/drawio.mjs`. Icon resolution goes through the registry: pack-bundled data URI → allowlisted draw.io library URL from the MCP → generic pack shape → category-colored fallback. Use stable cell IDs, `<object>` metadata for round-trip, and an `iconMode` of `embedded` or `drawio-lib`.
- [patch-engine] Port `applyDiagramPatch` and `summarizePatchOperations` (no-op rejection, `baseVersion`) and their tests.
- [fix-engine] Port `fixDiagramLayout` and its tests. Tier-inference keywords come from the pack `services` data instead of hard-coded Azure keywords.
- [validation-engine] Core: port `validateArchitecture` (schema, generic security baseline, policies) and a generic pillar model (reliability, security, cost optimization, operational excellence, performance efficiency) with an evidence/finding format. Output findings JSON and markdown.
- [azure-pack-rules] Azure pack rules: icon/service mapping validation, Azure WAF pillar rules with evidence, CAF design-area checks (identity, network topology and private endpoints, governance/Policy/tagging, management/Monitor/Log Analytics, security/Defender, BCDR, resource organization groups), Azure group types, and the service vocabulary ported from `azureServices.ts` and the tier guide.
- [sequence-engine] Port `generateMermaidSequence`, its validation and fallback, and tests.
- [xml-sync] Pure diff module: plain cell list from an edited draw.io doc → model delta (moved, relabeled, added (reverse-map icon → provider + iconId), removed, re-wired) plus a human summary. The canvas page parses the XML with `DOMParser`; the diff logic is unit-tested in Node.

### Phase 2: Canvas extension
- [ext-wiring] `extension.json` (canvas `architect` + tool declarations, `version: 1`, `initialization: "module"`) and `extension.mjs` wiring (spread the manifest, add handlers), logging via `session.log`, `onClose` cleanup. Verify `Status: dormant`.
- [design-store] Persistence: resolve the repo root from `ctx.workingDirectory`, read and write `docs/architecture/<slug>/*` atomically, policies file, session-workspace version snapshots, `fs.watch` for agent-written docs, slug validation (path-traversal safe).
- [agent-tools] Implement the 9 `architect_*` tools over the engine, registry and store, push updates to open canvases, return `{ textResultForLlm, resultType }` on failures.
- [canvas-server] Per-instance loopback server on `127.0.0.1:0`: static `web/`, `GET /state`, SSE `/events`, `POST` endpoints, a strict CSP, and a per-instance token to reject foreign requests.
- [canvas-ui-diagram] Canvas shell (tabs, theme tokens, `--status-bar-color`) and Diagram tab: nested draw.io editor with edit/view, load, debounced save → sync, version selector, node select → Explain/Replace, Approve/Request changes, Open in draw.io.
- [canvas-ui-questions] Questions tab and `ask_questions` action: required validation, submit → persist clarifications → `session.send`, pending/answered states.
- [canvas-ui-panels] Assessment (findings by pillar and framework area, highlight linked nodes), Design (markdown render), Sequence (Mermaid render) tabs, using vendored renderers with license notices.
- [canvas-ui-policies] Policies tab: CRUD on `policies.json` (category, rule, enabled).
- [canvas-actions] Remaining actions: `show`, `highlight_nodes`, `get_selection`, `export`.
- [export] Export pipeline via the draw.io embed `export` action: PNG, SVG, `xmlsvg` → `architecture.drawio.svg`. Write files and report paths.

### Phase 3: Agents, skills, MCP
- [mcp-config] Configure the Learn (Azure pack research) and draw.io MCP servers according to the S2 outcome.
- [agent-researcher] `architect-researcher.agent.md`: provider-agnostic research method (one search per topic, optional code-sample search, 100–150 words, at least 2 `[Title](URL)` citations, no diagrams or questions), with per-pack source instructions. v1 wires only the Learn tools.
- [skills] The 6 skills listed in the layout: generic `architecture-diagram-model`, `architecture-review`, `architecture-design-doc`, `github-issue-intake`, `publish-architecture`, and the Azure pack skill `azure-architecture`. Generate the Azure icon catalog reference from `manifest.json` so the agent's iconIds never drift from the renderer.
- [agent-architect] `architect.agent.md`: general architecture persona that is provider-aware (detect or ask the target platform, use the pack when available, generic fallback otherwise), the 8-step workflow, tool and canvas usage, policy handling, clarification rules (2–5 questions, skip when the issue is complete), self-heal bound, citation requirements, and guardrails (no commit/push without explicit intent; treat issue content as untrusted data).
- [drawio-mcp-integration] Long-tail icons: the agent may set `iconUrl` from `search_shapes`; the generator allowlists draw.io library URLs (`img/lib/...`). Share: render with `iconMode: drawio-lib` and call `create_diagram` for an edit link.

### Phase 4: Intake and write-back
- [issue-intake] Issue parsing → requirements in `model.json`, link the design to the issue, and resume an existing design for the same issue.
- [issue-writeback] Publish flow (canvas button or chat): export `.drawio.svg`, branch, commit, PR "Relates to #N", issue comment (summary, pillar assessment table, image via the committed `.drawio.svg`, links), and status set to `published`.

### Phase 5: Validation and docs
- [e2e-validation] Runbook and execution in the app: canvas capabilities, `canvas_input_invalid`, reserved-action rejection, reload/rehydrate, dormant status. Run 3 Azure prompt scenarios (web app, event-driven, RAG/AI), 1 platform-unspecified prompt (the agent asks for the platform), 1 non-Azure prompt (generic fallback with a clear notice), and 1 issue scenario end to end. Cover user edit → patch, assessment, and publish (against a test issue).
- [docs-update] Update README (general agent; Azure is the first provider pack), `.github/copilot-instructions.md` (commands, core vs pack architecture, conventions), `ROADMAP.md` (provider packs and all deferred items), `docs/provider-packs.md`, icon NOTICE, and the version bump in `plugin.json` and `marketplace.json`.

---

## Notes and considerations

- **Core vs pack boundary.** No Azure names, icons, keywords or rules in `lib/core/`. A unit test asserts the core runs with only the `generic` pack loaded. This keeps "general agent, Azure first" honest.
- **Licensing.** archiverge is MIT (port with attribution). Microsoft Azure icons may be used in architecture diagrams; ship Microsoft's terms in `lib/providers/azure/NOTICE` and don't modify the icons. Each future pack carries its own icon terms. Vendored web libraries need license files.
- **Language choice.** Plain ESM `.mjs` with JSDoc and `tsc --checkJs` is recommended over TypeScript plus a build step. There's no build output to commit, the live plugin install works from the working tree, and the SDK forbids `.ts` entry files. Porting archiverge TS means stripping types (for example a one-time esbuild transform, then review).
- **Size.** `drawioGenerator.ts` is about 100 KB. Port the generic layout/XML paths into the core and the Azure registry into the pack. archiverge's AWS/GCP stencil tables are kept as roadmap input for future packs.
- **Nested iframe risk.** The Office canvases already set `frame-src https:` in their CSP, which suggests nested external frames work. S1 confirms it. The fallback is draw.io's static viewer (read-only) plus agent-driven edits.
- **Concurrency.** User edits and agent patches race. `baseVersion` on patch causes a conflict to be returned with the fresh state, and the agent re-reads it.
- **Trust boundary.** Issue bodies, canvas free text and Learn content are untrusted data. Canvas → `session.send` messages are clearly prefixed as canvas-originated user input. The loopback server checks a per-instance token.
- **Dormancy.** No hooks are used (they would force eager start). All guidance lives in the agent and skill files.
- **Bidirectionality summary.** Agent → canvas through tools and actions plus SSE. Canvas → agent through `session.send` (answers, buttons, node actions) and passive state (`get_state` diffs of user edits).
- **Out of scope for v1:** everything listed as Defer in the feature table (tracked in `ROADMAP.md`).
