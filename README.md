# architect-copilot

A GitHub Copilot plugin, built mainly for the **GitHub Copilot app**, that adds **Architect**: a
general-purpose software and cloud architecture agent that designs with you through an interactive
canvas in the app's side panel.

Give it a prompt or a GitHub issue. Architect asks clarifying questions in the canvas, researches
authoritative documentation, applies the platform's best-practice frameworks, and draws the
architecture as an editable **draw.io** diagram with **official provider icons**. You can edit the
diagram directly; the agent sees your edits, explains components, applies changes, assesses the
design, writes an ADR-style design document and, when you ask, publishes everything to a pull
request and comments on the issue.

**Provider packs.** Architect is not Azure-specific: platform knowledge lives in provider packs.
This version ships the **Azure** pack (official Azure Architecture Icons, Azure Well-Architected
Framework pillar checks, Cloud Adoption Framework landing-zone checks and CAF naming, Microsoft Learn
research). Other platforms (AWS, GCP, Kubernetes, on-premises) get generic shapes and generic pillar
checks until their packs exist; see [ROADMAP.md](ROADMAP.md) and [docs/provider-packs.md](docs/provider-packs.md).

## What you get

| | |
|---|---|
| **Agent** `architect-copilot:architect` | Intake (prompt or issue) → clarify → research → design → assess and self-heal → document → iterate → publish. |
| **Research sub-agent** `architect-copilot:architect-researcher` | One cited 100-150 word summary per topic from Microsoft Learn (MCP); restricted to research tools. |
| **Architect canvas** | Tabs for the **Diagram** (embedded draw.io editor, version history, explain/replace selection, fix layout, export, open in draw.io), **Questions** (clarification form), **Assessment** (pillar scores, findings with evidence and Learn links, highlight in diagram), **Design** (rendered `design.md` with Mermaid), **Sequence** and **Policies** (team governance rules). Approve, request changes and publish from the toolbar. |
| **Deterministic engine** | Structural JSON → repair → layered layout → draw.io XML with embedded official icons; patch refinement with optimistic concurrency; validation; pillar scoring; Mermaid sequence; sync of your editor changes back into the model. |
| **Skills** | `architecture-diagram-model`, `azure-architecture`, `architecture-review`, `architecture-design-doc`, `github-issue-intake`, `publish-architecture`. |
| **MCP servers** (agent-scoped) | Microsoft Learn (`https://learn.microsoft.com/api/mcp`) and draw.io (`https://mcp.draw.io/mcp`, long-tail icon search). |

Every design lives in your repository:

```text
docs/architecture/
├── policies.json                 # team governance policies (Policies tab)
└── <slug>/
    ├── model.json                # structural model, requirements, answers, assessment, status
    ├── architecture.drawio       # editable diagram (official icons embedded)
    ├── architecture.drawio.svg   # editable SVG that renders on GitHub (export)
    ├── design.md                 # ADR-style design document with citations
    ├── assessment.md             # validation + pillar + framework findings
    └── sequence.md               # Mermaid sequence diagram
```

## Install

```shell
copilot plugin marketplace add hosseinzahed/architect-copilot
copilot plugin install architect-copilot@architect-copilot
```

In the GitHub Copilot app, pick the **architect** agent and try:

- `Design a zone-redundant web app on Azure for 50k daily users with Entra ID sign-in and a SQL database.`
- `Design the architecture for #42` (or an issue URL)
- `Design an event-driven order pipeline` (Architect asks for the platform)

## Develop locally

```shell
copilot plugin marketplace add <path-to-this-repo>
copilot plugin install architect-copilot@architect-copilot
npm ci
npm run check            # generated files up to date + typecheck + unit tests
```

The plugin loads live from `plugins/architect-copilot/`, so edits take effect in the next session (or
after `extensions_reload` for extension code).

| Command | What it does |
|---|---|
| `npm test` | Unit and integration tests (`node --test`). |
| `npm run typecheck` | `tsc --checkJs` over the JSDoc-typed `.mjs` sources. |
| `npm run generate` | Regenerate `extension.json` (from `lib/app/manifest.mjs`) and the Azure icon catalog skill reference. |
| `npm run runtime-check` | Boot the real Copilot runtime through the SDK with the plugin loaded and verify discovery, dormancy, agents, skills, tools, canvas actions and agent tool allowlists. No model calls; needs an installed Copilot CLI. |
| `npm run test:e2e` | Drive the canvas page in Chrome (Playwright) against a draw.io protocol stub. Set `PLAYWRIGHT_CORE` to a `playwright-core` folder and `CHROME` to a Chrome binary. |
| `npm run sync:icons:azure` | Re-sync the official Azure icons into the Azure pack. |

## Layout

```text
.github/plugin/marketplace.json            # marketplace listing (public + local dev)
plugins/architect-copilot/                 # plugin root (Agent Plugins 1.0) — what gets installed
├── plugin.json
├── skills/<name>/SKILL.md                 # 6 skills (+ references)
└── com.github.copilot/
    ├── agents/                            # architect + architect-researcher
    └── extensions/architect-canvas/
        ├── extension.json                 # generated declarations (dormant until first use)
        ├── extension.mjs                  # wiring only
        ├── lib/core/                      # provider-agnostic engine
        ├── lib/providers/                 # registry + packs: generic, azure (icons, rules, NOTICE)
        ├── lib/app/                       # store, service, tools, canvas server, manifest
        └── web/                           # canvas page + vendored marked, DOMPurify, Mermaid
scripts/                                   # icon sync, generators, runtime check (not shipped)
test/                                      # node:test suites + opt-in browser e2e (not shipped)
```

See [.github/copilot-instructions.md](.github/copilot-instructions.md) for architecture and
conventions.

## Credits and licenses

- The deterministic layout, draw.io generation, patch, fix, validation and sequence logic are ported
  from [archiverge](https://github.com/hosseinzahed/archiverge) (MIT).
- Azure icons: Microsoft Azure Architecture Icons, used under
  [Microsoft's icon terms](plugins/architect-copilot/com.github.copilot/extensions/architect-canvas/lib/providers/azure/NOTICE.md).
- Vendored web libraries and their licenses:
  [web/vendor](plugins/architect-copilot/com.github.copilot/extensions/architect-canvas/web/vendor/README.md).
- The diagram editor is the hosted [draw.io](https://www.drawio.com/) embed (`embed.diagrams.net`).
