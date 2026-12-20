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
   `input: { "slug": "<slug>", "format": "xmlsvg" }`. Always pass the slug: the canvas switches to that
   design, shows its current version without highlights, and writes `architecture.drawio.svg`, which
   renders on GitHub and opens in draw.io. If the export fails because the design changed meanwhile,
   re-read the state and export again. If the canvas page is not connected, ask the user to show the
   canvas and retry; if that is impossible, publish without the SVG and say so.

## 2. Branch, commit, pull request

Check the index first: `git diff --cached --name-only` must be empty. If other changes are already
staged, stop and ask the user to commit or unstage them; never publish them along with the design.

```bash
git switch -c architecture/<slug>            # or the branch the user chose
git add -- docs/architecture/<slug>/
# Only if docs/architecture/policies.json exists, has changes and the user approved them:
git add -- docs/architecture/policies.json
git commit -m "docs(architecture): <title>" -m "Relates to <owner>/<repo>#<number>" -- docs/architecture/<slug>/
#   (append docs/architecture/policies.json to the pathspec when you staged it)
git push -u origin architecture/<slug>
gh pr create --title "Architecture: <title>" --body-file <file> --base <default-branch>
```

- The path-restricted `git commit ... -- <paths>` commits only the design folder (and the policies
  file when included), even if something else gets staged. Never commit unrelated changes, secrets or
  the session scratch data.
- `policies.json` does not exist until someone saves governance policies; skip it then (adding a
  missing path fails). Check `git status --porcelain -- docs/architecture/policies.json` and include it
  only when it is new or modified and the user agreed.
- Reference the source issue with its repository-qualified form, `<owner>/<repo>#<number>` (from the
  design's `source.repo` and `source.number`), in the commit message and the PR body. A bare
  `#<number>` would link an issue in the PR's repository, which can be a different issue.
- PR body: summary, link to `design.md`, the pillar table, top risks, and
  `Relates to <owner>/<repo>#<number>` (use `Closes` only if the user says the issue is done; it only
  closes issues in the PR's own repository).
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

## 4. Record it on the same branch

1. `architect_update_design` with `status: "published"` and `publish: { branch, prUrl, commentUrl }`.
   This updates `docs/architecture/<slug>/model.json`.
2. Commit and push that metadata to the same branch so the PR (and every later checkout) carries the
   published state:

   ```bash
   git commit -m "docs(architecture): record publish links for <slug>" -- docs/architecture/<slug>/model.json
   git push
   ```

3. Tell the user what was published and where.

If any step fails (no push rights, branch protection), stop, report the error and leave the local
commit in place; do not force-push or retry with different credentials.
