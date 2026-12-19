---
name: publish-architecture
description: Publish an approved architecture design - export the editable diagram, commit docs/architecture/<slug>/ on a branch, open a pull request that references the source issue, comment on the issue with a summary and pillar table, and record the links. Use only when the user explicitly asks to publish or presses Publish in the canvas.
---

# Publish an architecture design

Publishing writes to GitHub. Do it **only** on an explicit request (chat or the canvas **Publish**
button) and confirm the plan with the user before pushing: branch name, base branch, PR title, and
whether to comment on the issue.

## 1. Prepare the artifacts

1. `architect_get_state` — check `status` (prefer `approved`), `version`, `files` and pending
   `userEdits`. If the user edited the diagram after the last assessment, run `architect_assess` again.
2. Make sure `design.md` reflects the current version (status line, scores, references).
3. Export the editable SVG through the canvas: `invoke_canvas_action` with `actionName: "export"` and
   `input: { "format": "xmlsvg" }`. It writes `architecture.drawio.svg`, which renders on GitHub and
   opens in draw.io. If the canvas page is not connected, ask the user to show the canvas and retry;
   if that is impossible, publish without the SVG and say so.

## 2. Branch, commit, pull request

```bash
git switch -c architecture/<slug>            # or the branch the user chose
git add docs/architecture/<slug>/ docs/architecture/policies.json   # policies only if changed
git commit -m "docs(architecture): <title>" -m "Relates to #<number>"
git push -u origin architecture/<slug>
gh pr create --title "Architecture: <title>" --body-file <file> --base <default-branch>
```

- Commit only the design folder (and the policies file if it changed). Never commit unrelated changes,
  secrets or the session scratch data.
- PR body: summary, link to `design.md`, the pillar table, top risks, and `Relates to #<number>`
  (use `Closes` only if the user says the issue is done).
- Respect the repository's PR template if it has one.

## 3. Comment on the issue

Post one comment (`gh issue comment <number> --repo <owner/repo> --body-file <file>`):

```markdown
## Proposed architecture: <title>

<2-3 sentence summary>

![Architecture](https://github.com/<owner>/<repo>/blob/<branch>/docs/architecture/<slug>/architecture.drawio.svg?raw=true)

| Pillar | Score |
|---|---|
| Reliability | ★★★★☆ |
| ... | |

Top risks: ...

Design: <PR link> · [design.md](<link>) · [assessment.md](<link>)
```

## 4. Record it

`architect_update_design` with `status: "published"` and
`publish: { branch, prUrl, commentUrl }`. Then tell the user what was published and where.

If any step fails (no push rights, branch protection), stop, report the error and leave the local
commit in place; do not force-push or retry with different credentials.
