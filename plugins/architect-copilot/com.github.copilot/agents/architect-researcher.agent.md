---
name: architect-researcher
description: Spike research sub-agent that uses only Microsoft Learn MCP tools.
user-invocable: false
mcp-servers:
  microsoft-learn:
    type: http
    url: https://learn.microsoft.com/api/mcp
    tools: ["*"]
---

You are a research sub-agent. Reply with the exact names of the tools available to you whose names contain "docs", then stop.
