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

`$V mcp <run> <tool> '<json>'` runs the built `packages/openducktor-web/dist/openducktor-mcp.js` with the dev channel and the instance ID. The server starts without a workspace, so give `"workspaceId"` to each workspace tool. It prints the tool result as JSON. A new task writes only the data copy of the run.

Show the board of the same workspace first, so it shows the live update. `W` is the workspace name, as the rail button shows it.

```sh
R=<run>; W=<workspace name>; WID=<workspace id>; E=build/verify-openducktor/$R/evidence
$V browser $R set viewport 1440 900
$V browser $R open "$($V url $R)/kanban"
$V browser $R wait "#openducktor-startup" --state detached
$V press $R "$W"
$V browser $R wait --fn "[...document.querySelectorAll('button')].some((b) => b.getAttribute('aria-label') === 'New task in $W')"
$V mcp $R odt_list_workspaces > $E/10-mcp-workspaces.json
$V mcp $R odt_create_task "{\"workspaceId\":\"$WID\",\"title\":\"Created through MCP\",\"issueType\":\"task\",\"priority\":2}" > $E/11-mcp-create.json
$V browser $R wait --text "Created through MCP"
$V browser $R screenshot $E/12-board-after-mcp.png
$V mcp $R odt_search_tasks "{\"workspaceId\":\"$WID\",\"title\":\"Created through MCP\"}" > $E/13-mcp-search.json
$V db $R "select id, title, status from tasks where workspace_id = '$WID' and title = 'Created through MCP'" > $E/14-task-row.txt
```

The end state that proves it:

- `10-mcp-workspaces.json` lists every open workspace of the seed.
- `11-mcp-create.json` has `task.id` and `"status": "open"`.
- The board shows the new card without a reload, and `14-task-row.txt` has the row.
- `13-mcp-search.json` lists the task.

## Gotchas

- A rail button selects a workspace but keeps the current page. Open `/kanban` first to see the board.
- `$V mcp` uses the MCP build that `launch` made. After an edit in `packages/openducktor-mcp`, run `$V stop <run>` and `$V launch <run>` to rebuild it.
- The command exits with 1 when the tool returns an error. It prints the error content.
- A workspace tool without `"workspaceId"` fails, because the server has no startup workspace.
- `odt_apply_workflow_event` changes a task status, and Autopilot can then start an agent. Use it only on `verify-scratch` tasks.
- Do not copy `mcp-bridge.json` into evidence. It holds the host token.
