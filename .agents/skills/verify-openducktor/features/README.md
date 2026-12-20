# Feature map

One file for each user-facing feature. Each file tells what the feature is, how a user reaches it, how to drive it with `odt-verify`, and which end state proves it. All commands use `V=.agents/skills/verify-openducktor/scripts/odt-verify` and a seeded run from [the skill](../SKILL.md). A journey that changes Git or a process uses the workspace `verify-scratch`.

| Feature | File | Journeys | Code | Last proven | Fails when broken |
|---|---|---|---|---|---|
| First-run onboarding and workspace | [onboarding.md](onboarding.md) | `onboarding` (`--empty` runs) | `packages/frontend/src/pages/onboarding`, `packages/frontend/src/components/features/repository` | 2026-12-20 | Workspace name field ignores typing |
| Tasks on the Kanban board | [tasks-kanban.md](tasks-kanban.md) | `tasks-kanban`, `task-card-view`, `kanban-label-filter` | `packages/frontend-core/src/tasks`, `packages/frontend/src/pages/kanban`, `packages/frontend/src/components/features/kanban`, `packages/host/src/application/tasks`, `packages/host/src/adapters/sqlite` | 2026-12-20 | `tasks-kanban`: Create task dialog drops the labels. `task-card-view`: cards ignore Compact; the host does not save Compact. `kanban-label-filter`: the board filter ignores the selected labels; `Clear` keeps the labels |
| MCP task tools | [mcp-task-tools.md](mcp-task-tools.md) | `mcp-task-tools` | `packages/openducktor-mcp`, `packages/frontend-core/src/tasks/task-stream-controller.ts`, `packages/host/src/application/tasks`, `packages/host/src/adapters/sqlite` | 2026-12-20 | Board ignores task events of other clients; the host drops the first label of a new task |
| Settings | [settings.md](settings.md) | `settings` | `packages/frontend/src/components/features/settings` | 2026-12-20 | Tile letters saved in lowercase |
| Agent sessions | [agent-sessions.md](agent-sessions.md) | `workspace-session`, `task-session`, `session-start` (billed) | `packages/frontend-core/src/sessions`, `packages/frontend-core/src/workspace-sessions`, `packages/frontend-core/src/git`, `packages/frontend/src/pages/sessions`, `packages/frontend/src/pages/workspace-sessions`, `packages/frontend/src/pages/agents`, `packages/frontend/src/components/features/agents`, `packages/frontend/src/components/features/workspace-sessions`, `packages/host/src/application/agent-sessions` | 2026-12-20 | Transcript loads empty; git panel tabs lose their counts. `session-start` has no broken-feature run, because each run bills usage |
| File actions | [file-actions.md](file-actions.md) | Right-click on chat file links, `Files` and `Diffs` rows, panel tabs, and web links; `More file actions` in a file tab | 2026-12-20: every menu, `Download`, `Copy full path`, and bulk close with its question |

On 2026-12-18, the tasks, MCP, and session journeys also passed while a development host of the seed dir ran.

A journey counts as proof only after it failed once against a broken feature. The last column names the break of that run: the feature code was changed in the checkout, the journey failed with a `FAIL` line for that cause, and it passed again after the file was restored.

When you add or change a journey, run every journey of its row that `journey all` runs, then update the `Last proven` cell of the row. A regression pass with no change to the skill changes no file. When a new feature ships, add a feature file and a journey script, then break the feature once and fill the last column. A feature without a journey has no maintained proof path.
