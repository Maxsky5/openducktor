# Journey mcp-task-tools: list workspaces, create a task, and search for it through the dev MCP
# server. Proves the reply of each tool, the task row, and the live update of the open board.
pick_seeded_workspace
WID=$(db_value "select workspace_id from workspaces where workspace_name = $(sql_string "$W")")
title="Created through MCP $(date +%s)"

open_board "$W"
mcp_call odt_list_workspaces >"$E/10-mcp-workspaces.json" || fail "odt_list_workspaces failed. Read $E/10-mcp-workspaces.json."
mcp_call odt_create_task "{\"workspaceId\":\"$WID\",\"title\":\"$title\",\"issueType\":\"task\",\"priority\":2}" >"$E/11-mcp-create.json" ||
  fail "odt_create_task failed. Read $E/11-mcp-create.json. The default workflow of '$W' can lack the issue type task: set W to another workspace."
wait_for "the open board shows the new card without a reload" --text "$title"
ab screenshot "$E/12-board-after-mcp.png" >/dev/null
mcp_call odt_search_tasks "{\"workspaceId\":\"$WID\",\"title\":\"$title\"}" >"$E/13-mcp-search.json" || fail "odt_search_tasks failed. Read $E/13-mcp-search.json."
row=$(db_value "select status from tasks where workspace_id = $(sql_string "$WID") and title = $(sql_string "$title")")
printf '%s\n' "$row" >"$E/14-task-row.txt"

expect_equal "workspaces that odt_list_workspaces returns" "$(db_value "select count(*) from workspaces where closed = 0")" "$(json_value "$E/10-mcp-workspaces.json" 'd.workspaces.length')"
expect_equal "status that odt_create_task returns" "open" "$(json_value "$E/11-mcp-create.json" 'd.task.status')"
expect_equal "tasks that odt_search_tasks finds" "1" "$(json_value "$E/13-mcp-search.json" 'd.totalCount')"
expect_equal "status of the task row" "open" "$row"
