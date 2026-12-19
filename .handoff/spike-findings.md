# Spike findings

## S1: nested draw.io editor inside the canvas (PASSED)

- The Copilot app loaded the loopback canvas page (`data-color-mode="dark"` set by the host) and the nested
  `https://embed.diagrams.net` iframe initialized under CSP `frame-src https://embed.diagrams.net`.
- JSON protocol sequence observed: `configure` → `init` → `load` (modelBounds returned) → `export` (json, xmlsvg).
- `export` with `format: "json"` returns `data` as an **object** (not a string): `{version, pages:[{cells:[...]}]}`,
  cells carry `metadata` from `<object>` attributes. No geometry, so position sync needs the XML (autosave).
- `export` with `format: "xmlsvg"` returns a base64 SVG data URI whose `content` attribute embeds the mxfile;
  the response `format` field reports `svg`.
- URL-encoded `data:image/svg+xml,` icons render in the editor.
- diagrams.net returns **403 for `HeadlessChrome` user agents**; headless test drivers must override the UA.
- The host only loads the canvas page when the panel is shown; unattended validation needs a headless driver.

## S2: plugin agent + MCP servers (PASSED)

- Agent-scoped `mcp-servers` frontmatter with `type: http` works for plugin agents (Agent Plugins layout,
  `com.github.copilot/agents/`). Tool names: `microsoft-learn-microsoft_docs_search`,
  `microsoft-learn-microsoft_docs_fetch`, `drawio-create_diagram`, `drawio-create_semantic_diagram`,
  `drawio-get_drawio_reference`, `drawio-search_shapes`. (`microsoft_code_sample_search` was not listed while the
  Learn server was still connecting; treat it as optional.)
- Plugin agents are namespaced: `--agent architect-copilot:architect`; sub-agent `architect-copilot:architect-researcher`
  is invokable from the main agent via the task tool.
- MCP servers loaded by the parent are visible to the sub-agent, so the researcher must restrict itself with a
  `tools:` allowlist.
- Decision: agent-scoped MCP servers (no plugin-level `mcp.json`).
- Test command: `copilot --plugin-dir .\plugins\architect-copilot --agent architect-copilot:architect --allow-all-tools -p "..."`.
