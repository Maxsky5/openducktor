# Feature map

One file for each user-facing feature. Each file tells what the feature is, how a user reaches it, how to drive it with `odt-verify`, and which end state proves it. All commands use `V=.agents/skills/verify-openducktor/scripts/odt-verify` and a seeded run from [the skill](../SKILL.md). A journey that changes Git or a process uses the workspace `verify-scratch`.

| Feature | File | Journeys | Last proven | Fails when broken |
|---|---|---|---|---|
| First-run onboarding and workspace | [onboarding.md](onboarding.md) | `onboarding` (`--empty` runs) | 2026-12-19 | Workspace name field ignores typing |
| Tasks on the Kanban board | [tasks-kanban.md](tasks-kanban.md) | `tasks-kanban` | 2026-12-19 | Create task dialog drops the labels |
| MCP task tools | [mcp-task-tools.md](mcp-task-tools.md) | `mcp-task-tools` | 2026-12-19 | Board ignores task events of other clients |
| Settings | [settings.md](settings.md) | `settings` | 2026-12-19 | Tile letters saved in lowercase |
| Agent sessions | [agent-sessions.md](agent-sessions.md) | `workspace-session`, `task-session`, `session-start` (billed) | 2026-12-19 | Transcript loads empty; git panel tabs lose their counts. `session-start` has no broken-feature run, because each run bills usage |

On 2026-12-18, the tasks, MCP, and session journeys also passed while a development host of the seed dir ran.

A journey counts as proof only after it failed once against a broken feature. The last column names the break of that run: the feature code was changed in the checkout, the journey failed with a `FAIL` line for that cause, and it passed again after the file was restored.

Update the `Last proven` cell when a run proves a journey. When a new feature ships, add a feature file and a journey script, then break the feature once and fill the last column. A feature without a journey has no maintained proof path.
