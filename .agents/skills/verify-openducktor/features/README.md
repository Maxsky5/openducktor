# Feature map

One file for each user-facing feature. Each file tells what the feature is, how a user reaches it, how to drive it with `odt-verify`, and which end state proves it. All commands use `V=.agents/skills/verify-openducktor/scripts/odt-verify` and a run from [the skill](../SKILL.md).

| Feature | File | Entry points | Last proven |
|---|---|---|---|
| First-run onboarding and workspace | [onboarding.md](onboarding.md) | `/onboarding`, `Open repository` in the sidebar | 2026-12-16, run `proof-tasks-1`, `/onboarding` only |
| Tasks on the Kanban board | [tasks-kanban.md](tasks-kanban.md) | `New task in <workspace>`, `/kanban`, task details sheet | 2026-12-16, run `proof-tasks-1`, create path only |
| MCP task tools | [mcp-task-tools.md](mcp-task-tools.md) | `odt_*` tools of `openducktor-mcp` | 2026-12-16, run `proof-tasks-1`, list, create, and search only |
| Settings | [settings.md](settings.md) | `Settings` in the sidebar | 2026-12-16, exploration run, no evidence kept |
| Agent sessions | [agent-sessions.md](agent-sessions.md) | `Start <role>` on a card or in task details, `/sessions` | Not proven: the start bills real model usage |

Update the `Last proven` cell when a run proves a journey, and add a file when a new feature ships. A feature without a file has no maintained proof path.
