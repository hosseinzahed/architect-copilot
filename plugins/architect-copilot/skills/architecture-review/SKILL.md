---
name: architecture-review
description: How the architect agent assesses a design - running architect_assess, reading findings and pillar scores, one bounded self-heal patch pass, highlighting evidence in the canvas, and reporting risks and trade-offs. Use after rendering a diagram and whenever the user asks for a review, assessment or WAF/CAF check.
---

# Architecture review

The deterministic assessment is the source of truth for structure; your job is to interpret it
against the requirements and the research, fix what you can, and be honest about the rest.

## Run it

1. `architect_assess` with the design slug (optionally `focus`, e.g. `"security"`). It writes
   `assessment.md` and fills the canvas Assessment tab.
2. Read the result:
   - `status` and `counts` (`fail` blocks deployment; `warn` needs a decision; `info` asks you to
     confirm something, such as a governance policy written in prose).
   - `frameworks[].scores`: pillar scores 0-5 per framework. Azure designs use the Azure
     Well-Architected Framework; platforms without a pack use the generic pillar model.
   - `failures`, `warnings`, `review`: each finding has an `id`, `category`, `message`,
     `recommendation`, optional evidence `nodes` and a `reference` URL.

## Findings categories

| Category | Source |
|---|---|
| Diagram schema, Icon/service mapping | Structural validation (always). |
| Security baseline | Generic capability checks: identity, secrets, observability, backup, ingress protection, CI/CD. |
| Governance policies | Team policies from `docs/architecture/policies.json`; `fail` when a policy's forbid/require terms are violated, `info` for prose rules you must check yourself. |
| `<Framework>: <Pillar>` | Pillar checks contributed by the provider pack (Azure WAF) or the generic model. |
| `CAF: <design area>` | Azure landing-zone design areas and CAF naming. |

## Self-heal (bounded)

- If there are `fail` findings, or warnings that contradict the requirements (for example no backup
  while the RTO is 1 hour), fix them with **one** `architect_patch_diagram` pass (read
  `architect_get_state` first for the current `version`), then run `architect_assess` again.
- Do not loop. Do not add components only to raise a score: if a gap is an accepted trade-off
  (cost, simplicity, platform-provided control), say so and record it in `design.md`.
- Never weaken a requirement or a governance policy to make a check pass.

## Show the evidence

- Use the canvas action `highlight_nodes` with a finding's `nodes` and a short `message` to point the
  user at what matters most (one highlight at a time). Use `show` with `tab: "assessment"` when the
  user should read the full list.

## Report

In chat, keep it short:

1. Overall status and the pillar scores in one line each framework.
2. What you fixed in the self-heal pass.
3. Remaining risks and trade-offs (top 3-5), each with the reason and the reference link.
4. Decisions you need from the user.

Prose governance policies (`info`) must be addressed explicitly: explain how the design satisfies
each one or flag it as a gap.
