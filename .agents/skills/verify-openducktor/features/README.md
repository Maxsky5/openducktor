# Feature map

One file for each user-facing feature. Each file tells what the feature is, how a user reaches it, how to drive it with `odt-verify`, and which end state proves it. All commands use `V=.agents/skills/verify-openducktor/scripts/odt-verify` and a seeded run from [the skill](../SKILL.md). A journey that changes Git or a process uses the workspace `verify-scratch`.

| Feature | File | Entry points | Last proven |
|---|---|---|---|
| First-run onboarding and workspace | [onboarding.md](onboarding.md) | `/onboarding` (`--empty` runs), `Open repository` in the rail | 2026-12-18, `$V onboard` and `$V add-scratch` stress runs, no evidence kept |
| Tasks on the Kanban board | [tasks-kanban.md](tasks-kanban.md) | `New task in <workspace>`, `/kanban`, task details sheet | 2026-12-18, run `proof-final-1`, create path in seeded `fairnest` |
| MCP task tools | [mcp-task-tools.md](mcp-task-tools.md) | `odt_*` tools of `openducktor-mcp` | 2026-12-18, run `proof-final-1`, list, create, and search only |
| Settings | [settings.md](settings.md) | `Settings` in the sidebar | 2026-12-18, run `proof-final-1`, tile letters of `verify-scratch` |
| Agent sessions | [agent-sessions.md](agent-sessions.md) | `Recent` in the sidebar, `Open <role> session` on a card, `Start <role>`, `/sessions` | 2026-12-18, run `proof-final-1`: a workspace session, a Builder task session, and the start dialog up to the model list. Start is not proven: it bills real model usage |

Run `proof-seeded-2` (2026-12-18) proved the tasks, MCP, and session journeys while a development host of the seed dir ran; its `evidence/dev-host-alongside.log` is the log of that host.

Update the `Last proven` cell when a run proves a journey, and add a file when a new feature ships. A feature without a file has no maintained proof path.
