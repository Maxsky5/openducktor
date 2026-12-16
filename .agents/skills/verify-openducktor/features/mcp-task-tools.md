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

`$V mcp <run> <tool> '<json>'` runs the built `packages/openducktor-web/dist/openducktor-mcp.js` with the dev channel, the instance ID, and `--workspace-id verify-scratch`. It prints the tool result as JSON.

```sh
R=<run>; E=build/verify-openducktor/$R/evidence
$V mcp $R odt_list_workspaces > $E/10-mcp-workspaces.json
$V mcp $R odt_create_task '{"title":"Created through MCP","issueType":"task","priority":2}' > $E/11-mcp-create.json
$V browser $R wait --text "Created through MCP"
$V browser $R screenshot $E/12-board-after-mcp.png
$V mcp $R odt_search_tasks '{}' > $E/13-mcp-search.json
$V db $R "select id, title, status from tasks" > $E/14-task-rows.txt
```

The end state that proves it:

- `11-mcp-create.json` has `task.id` and `"status": "open"`.
- The board shows the new card without a reload, and the `tasks` table has the row.
- `13-mcp-search.json` lists the task, with `totalCount` equal to the number of `tasks` rows.

## Gotchas

- `$V mcp` uses the MCP build that `launch` made. After an edit in `packages/openducktor-mcp`, run `$V stop <run>` and `$V launch <run>` to rebuild it.
- The command exits with 1 when the tool returns an error. It prints the error content.
- Do not copy `mcp-bridge.json` into evidence. It holds the host token.
