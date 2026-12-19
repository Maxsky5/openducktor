# MCP task tools

Agents read and change tasks through the `odt_*` tools of the OpenDucktor MCP server (`packages/openducktor-mcp`). An external MCP client finds a dev host through `<config dir>/runtime/dev-instances/<instance>/mcp-bridge.json`. `docs/external-mcp.md` owns the contract.

## Sub-features

- Workspaces: `odt_list_workspaces`.
- Task reads: `odt_search_tasks`, `odt_read_task`, `odt_read_task_artifacts`, `odt_read_task_assets`.
- Task writes: `odt_create_task`, `odt_update_task`, `odt_set_task_artifact`, `odt_delete_task_artifact`, `odt_apply_workflow_event`, `odt_set_pull_request`.
- Sessions: `odt_list_sessions`, `odt_read_session`, `odt_send_session_message`, `odt_wait_session_reply`.
- The host pushes each write to open clients, so the Kanban board updates live.

## How to get to it (user POV)

A user adds the server to an MCP client with `OPENDUCKTOR_CHANNEL=dev OPENDUCKTOR_DEV_INSTANCE=<instance-id> bunx @openducktor/mcp@latest`. The agents that OpenDucktor starts get the server automatically.

## Driving it with odt-verify

Run `$V journey <run> mcp-task-tools` (`scripts/journeys/mcp-task-tools.sh`). It opens the board of the seeded workspace with the most open tasks (set `W` to choose another), calls `odt_list_workspaces`, `odt_create_task`, and `odt_search_tasks` through the dev MCP server, and checks:

- `odt_list_workspaces` returns each open workspace.
- `odt_create_task` with the labels `verify` and `mcp` returns status `open` and both labels, and the open board shows the new card without a reload.
- `odt_search_tasks` finds the task once, and the task row has status `open` and both labels.

Evidence goes to `evidence/mcp-task-tools/`. For one call by hand, run `$V mcp <run> <tool> '<json arguments>'`. It prints the tool result as JSON and exits with 1 on a tool error.

## Gotchas

- `odt_create_task` accepts only the issue types of the default workflow of the workspace. A custom workflow can leave out `task`. Then the journey fails with the tool error; set `W` to another workspace.
- A rail button selects a workspace but keeps the current page. Open `/kanban` first to see the board.
- `odt_apply_workflow_event` changes a task status. Use it only on `verify-scratch` tasks, as the skill rules say.
