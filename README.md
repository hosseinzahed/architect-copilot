# architect-copilot

A GitHub Copilot plugin, built mainly for the GitHub Copilot app, that provides a specialized software architecture agent. The agent works with you through an interactive canvas in the app's side panel.

> **Status:** scaffolded only. The agent, skills, and canvas are not implemented yet.

## Install

```powershell
copilot plugin marketplace add hosseinzahed/architect-copilot
copilot plugin install architect-copilot@architect-copilot
```

## Develop locally

```powershell
copilot plugin marketplace add <path-to-this-repo>
copilot plugin install architect-copilot@architect-copilot
```

The plugin loads live from `plugins/architect-copilot/`, so edits take effect in the next session.

## Layout

```text
.github/plugin/marketplace.json     # marketplace listing (public + local dev)
plugins/architect-copilot/          # plugin root (Agent Plugins 1.0)
├── plugin.json
├── skills/                         # portable skills: <name>/SKILL.md
└── com.github.copilot/
    ├── agents/                     # custom agents: <id>.agent.md
    └── extensions/                 # canvas extension: <name>/extension.mjs
```

See [.github/copilot-instructions.md](.github/copilot-instructions.md) for architecture and conventions.
