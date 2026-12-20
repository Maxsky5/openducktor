# Journey tasks-kanban: create a task through the Create task dialog in a seeded workspace.
# Proves the card in the Backlog lane, the task row, its label, and the task count.
pick_seeded_workspace
title="Verify greeting $(date +%s)"
count_tasks() { db_value "select count(*) from tasks t join workspaces w using (workspace_id) where w.workspace_name = $(sql_string "$W")"; }
before=$(count_tasks)

open_board "$W"
ab screenshot "$E/01-board-before.png" >/dev/null
press "New task in $W"
press "Task Standard implementation work item."
# A workspace with more than one workflow asks for one first. Keep the default.
wait_for "the workflow or the details step shows" --fn "!!document.querySelector('[role=radiogroup][aria-label=Workflows], [contenteditable=true]')"
if [[ $(ab eval "!!document.querySelector('[role=radiogroup][aria-label=Workflows]')") == true ]]; then
  press "Continue"
fi
wait_for "the description editor shows" '[contenteditable="true"]'
fill_field "Title *" "$title"
ab click '[contenteditable="true"]' >/dev/null || fail "Could not click the description editor."
ab keyboard type "Print a greeting from a shell script." >/dev/null || fail "Could not type the description."
ab find placeholder "Type a label and press Enter" fill verify >/dev/null || fail "Could not fill the label."
ab press Enter >/dev/null
ab screenshot "$E/02-create-form.png" >/dev/null
press "Create task"
wait_for "the dialog closes" --fn "!document.querySelector('[role=dialog]')"
# The toast "Task created" also shows the title, so wait for the card in its lane.
wait_for "the new card shows in the Backlog lane" --fn "[...document.querySelectorAll('[aria-label=\"Backlog lane\"] article')].some((a) => a.textContent.includes($(js_string "$title")))"
ab snapshot -i >"$E/03-board-after.txt"
ab screenshot "$E/03-board-after.png" >/dev/null

row=$(db_value "select t.status || '|' || t.issue_type || '|' || t.priority || '|' || t.description || '|' || coalesce(l.label, '')
  from tasks t join workspaces w using (workspace_id)
  left join task_labels l on l.workspace_id = t.workspace_id and l.task_id = t.id
  where w.workspace_name = $(sql_string "$W") and t.title = $(sql_string "$title")")
printf '%s\n' "$row" >"$E/04-task-row.txt"
expect_true "the card shows in the Backlog lane" snapshot_region_has "$E/03-board-after.txt" "Backlog lane" "article \"$title"
expect_equal "task row (status|type|priority|description|label)" "open|task|2|Print a greeting from a shell script.|verify" "$row"
expect_equal "task count of '$W'" "$((before + 1))" "$(count_tasks)"
