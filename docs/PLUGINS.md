# Skills, plugins and MCP

## Skills (`SKILL.md`)

```markdown
---
name: Product photo prompts
description: Use when the user wants product photography or e-commerce images.
activation: auto        # auto | always | manual
---
Instructions the assistant follows…
```

You can import skills from a URL (raw file or a GitHub `…/tree/<branch>/<folder>` link), from a folder in an authorised location (text resources are imported too and can be read through `skill_read`), by pasting, or by writing them in **Settings → Skills**.

**Auto** skills are added only when your request matches their description. Their token cost shows up in the Context dashboard.

## MCP servers

**Settings → Plugins & MCP → Add MCP server.** Uses the Streamable HTTP transport. A bearer token (or a custom auth header) is stored in the Keychain and attached natively. ZinoAgent discovers the server's tools; tools without the `readOnlyHint` annotation ask for confirmation by default. You can change the tier or disable each tool.

Local stdio MCP servers cannot run on iPadOS.

## `zino-plugin.json`

Plugins are declarative: ZinoAgent makes the HTTP calls itself, and plugin code is never downloaded or executed.

```json
{
  "schema": "zino-plugin/1",
  "id": "weather",
  "name": "Weather",
  "description": "Forecasts",
  "baseUrl": "https://api.example.com",
  "auth": { "type": "bearer", "label": "API token", "help": "Where to get it" },
  "headers": { "Accept": "application/json" },
  "test": { "path": "/me" },
  "tools": [
    {
      "name": "forecast",
      "description": "Forecast for a city",
      "method": "GET",
      "path": "/forecast/{city}",
      "parameters": { "type": "object", "properties": { "city": { "type": "string" }, "days": { "type": "number" } }, "required": ["city"] },
      "pick": ["date", "summary", "high", "low"],
      "tier": "read"
    }
  ],
  "commands": [{ "name": "wx", "help": "wx <city>", "subcommands": { "now": { "tool": "forecast", "args": ["city"] } } }]
}
```

- `auth.type` is one of `none`, `bearer`, `header` (`header` and `prefix`), `query` (`param`) or `basic` (`basicUser`).
- `{placeholders}` in `path` come from the arguments. The remaining arguments go in the query string for GET/DELETE and in the JSON body otherwise (override with `query` / `body` lists).
- `tier` defaults to `read` for GET and `confirm` for everything else.
- `commands` add terminal commands (for example `gh repos`, `cf zones` in the built-ins).
- Only `https` is allowed, except for local-network IPs.
