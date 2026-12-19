# Copilot instructions for architect-copilot

This repo builds **architect-copilot**, a GitHub Copilot plugin aimed primarily at the GitHub Copilot app. It ships a specialized software-architecture agent that works with the user bidirectionally through a custom **canvas extension** rendered in the app's side panel. The project is scaffolded only: the agent, skills, and canvas are not implemented yet.

## Commands

There is no build, test, or lint tooling yet. To install the plugin locally for development (one-time):

```powershell
copilot plugin marketplace add <path-to-this-repo>
copilot plugin install architect-copilot@architect-copilot
```

The plugin is then loaded **live** from `plugins/architect-copilot/` (nothing is copied), so edits take effect in the next session or after `/restart`. Inside a session:

- After editing extension code, call `extensions_reload`, then `extensions_manage` with `operation: "list"` and `operation: "inspect"`. `inspect` tails the extension log, which is the primary debugging surface.
- Validate the canvas with `list_canvas_capabilities({ canvasId })`, then `open_canvas({ canvasId, instanceId, input })`, then `invoke_canvas_action({ instanceId, actionName, input })`. Input that fails the schema should return `canvas_input_invalid`.
- `node --check <file>.mjs` is a quick syntax check for a single extension file.

## Layout and packaging

- `plugins/architect-copilot/` is the plugin root, meaning what gets installed. Everything else in the repo is tooling and docs and is not shipped.
- `plugin.json` uses the **Agent Plugins 1.0** manifest. Its schema is closed: only `$schema`, `name`, `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords`, and `extensions` are allowed. Here, `extensions` holds namespaced client data, not a path. Do not add legacy path fields such as `agents`, `skills`, `hooks`, `mcpServers`, or `"extensions": "dir/"`. Component locations are fixed by convention, matching the first-party Excel, Word, and PowerPoint canvas plugins bundled with the Copilot app:

  | Component | Path under `plugins/architect-copilot/` |
  |---|---|
  | Skills (portable) | `skills/<skill-name>/SKILL.md` |
  | MCP servers (portable) | `mcp.json` (must declare the same Agent Plugins `$schema` version as `plugin.json`) |
  | Custom agents | `com.github.copilot/agents/<id>.agent.md` |
  | Canvas or tool extensions | `com.github.copilot/extensions/<extension-name>/extension.mjs` |
  | Hooks | `com.github.copilot/hooks/hooks.json` |
  | Slash commands | `com.github.copilot/commands/` |

- Planned components: the architect agent at `com.github.copilot/agents/architect.agent.md` and the canvas extension at `com.github.copilot/extensions/architect-canvas/`.
- `.github/plugin/marketplace.json` lists the plugin (`source: ./plugins/architect-copilot`), so the repo serves as both the public marketplace (`copilot plugin marketplace add hosseinzahed/architect-copilot`) and the local dev marketplace. Keep `version` in sync between `plugin.json` and the marketplace entry.
- Do not put a copy of the canvas extension in `.github/extensions/`. It would load as a project extension alongside the plugin's copy, and duplicate tool names make the second extension fail to load.

## Architecture

The canvas extension is a forked Node process that talks JSON-RPC over stdio to the Copilot runtime. It calls `joinSession({ canvases, tools?, hooks? })` from `@microsoft/copilot-sdk/extension` and declares each canvas with `createCanvas({ id, displayName, description, inputSchema?, actions, open, onClose? })`. The app only embeds, in an iframe, the loopback URL that `open()` returns. The iframe has no privileged bridge to the host.

```mermaid
flowchart LR
    Agent["Architect agent<br/>(agents/architect.agent.md)"] -- "open_canvas / invoke_canvas_action" --> Runtime["Copilot runtime"]
    Runtime -- "JSON-RPC (stdio)" --> Ext["architect-canvas<br/>extension.mjs"]
    Ext -- "SSE /events (state push)" --> Iframe["Canvas iframe<br/>(app side panel)"]
    Iframe -- "fetch POST (user edits)" --> Ext
    Ext -- "ctx.session.send({ prompt })" --> Agent
    Ext <--> Store[("Durable artifacts<br/>(repo / session workspace)")]
```

Bidirectional flow:

- **Agent to canvas:** the agent opens the canvas and invokes its actions. Action handlers update durable state and push it to the iframe with Server-Sent Events from the extension's loopback HTTP server.
- **Canvas to agent:** iframe controls `fetch` the extension's own loopback endpoints. The handler either calls `ctx.session.send({ prompt })` to post into the conversation or records state that the agent reads through an action.
- Canvas `actions` are agent-facing only and are never rendered as UI. All buttons and controls must be in the iframe's own HTML.

## Extension conventions

These rules are enforced by the runtime or are easy to get wrong:

- The entry file must be `extension.mjs` (ESM; TypeScript is not supported). The runtime resolves `@microsoft/copilot-sdk` automatically, so do not add a `package.json` or `node_modules` for it.
- Never use `console.log`, because stdout is the JSON-RPC channel. Use `session.log(message, { level })` and debug through the extension log.
- Ship `extension.json` beside `extension.mjs` for request-driven activation, with `"version": 1`, `"initialization": "module"`, and `canvases`, `tools`, or `commands` arrays. `"version": 1` works on all CLI versions; the newer `schemaVersion` spelling makes older CLIs fall back to eager start. `extension.mjs` must import the manifest and spread each entry into `createCanvas`, adding only `open`, `onClose`, and action `handler`s. Any drift between the manifest and the registration fails the first open. A rejected manifest fails silently, so after reloading, confirm that `inspect` shows `Status: dormant`.
- A dormant extension starts only when a declared canvas, tool, or command is first used. Anything that must run earlier needs eager start (no `extension.json`). That includes hooks, `session.on` listeners, and `systemMessage`.
- Action names must not start with `canvas.`, and every declared action needs a `handler`. Handlers return raw values and throw `CanvasError(code, message)` for errors. The context field is `ctx.canvasId`, not `ctx.id`. Prefer `ctx.session` and `ctx.workingDirectory` over a module-level `session` variable.
- `open()` must be idempotent. It is re-invoked on reload or reconnect with `reason: "rehydrate"`. Key persistent state by a domain ID passed in `input`, such as a document path, and never by `instanceId`. Use these storage locations:
  - Architecture artifacts the user keeps go in the repo or workspace, where the file path is the durable ID.
  - Per-session scratch state goes in `session.workspacePath`.
  - User-global data goes under `$COPILOT_HOME/extensions/architect-canvas/artifacts/`.
- Bind HTTP servers only to `127.0.0.1:0`, because the host embeds only loopback URLs. Use one server per canvas instance and close it in `onClose`.
- Style the iframe with the host-injected theme variables (`--background-color-default`, `--text-color-default`, `--font-sans`, and so on), with fallbacks, and set an opaque `--status-bar-color` on `:root`.
- Tool names contributed by the extension must be globally unique across all loaded extensions.
- If the agent's frontmatter restricts `tools`, keep the canvas tools (`open_canvas`, `invoke_canvas_action`, `list_canvas_capabilities`) available.

## Reference

The installed Copilot SDK includes the authoritative extension docs and types. `extensions_manage({ operation: "guide" })` prints their paths; on Windows they are under `%LOCALAPPDATA%\Programs\GitHub Copilot\copilot-sdk\`. Read `docs/extensions.md`, `docs/agent-author.md`, `docs/examples.md`, `canvas.d.ts`, and `index.d.ts`. Canvas APIs are marked experimental, so check `canvas.d.ts` for current signatures rather than relying on memory.
