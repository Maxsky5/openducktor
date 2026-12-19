# Journey task-session: open the Builder session of a seeded task from its details sheet.
# Proves the transcript and the branch changes of the task worktree. It only reads.
pick_task() {
  local workspace task title directory
  while IFS='|' read -r workspace task title directory; do
    [[ -d $directory ]] || continue
    W=$workspace TASK_ID=$task TITLE=$title
    return 0
  done < <(db_value "select w.workspace_name, t.id, t.title, s.working_directory from task_sessions s
    join tasks t on t.workspace_id = s.workspace_id and t.id = s.task_id
    join workspaces w on w.workspace_id = t.workspace_id
    where w.closed = 0 and t.status != 'closed' and s.role = 'build' order by s.last_activity_at_ms desc")
  fail "No open seeded task has a Builder session with a worktree on disk."
}
pick_task
info "task: $TASK_ID $TITLE ($W)"

open_board "$W"
wait_for "the card shows" --text "$TITLE"
press "Open details for $TITLE"
press "Builder"
wait_for "the Builder session opens" --url "**/sessions?*kind=task*"
wait_for "the transcript shows" --fn "document.querySelectorAll('main article').length >= 2"
wait_for "the branch changes get their count" --fn "[...document.querySelectorAll('[role=tab]')].some((t) => t.textContent.startsWith('Branch changes') && t.querySelector('[aria-label\$=\" files\"], [aria-label\$=\" file\"]'))"
ab screenshot "$E/25-task-session.png" >/dev/null
ab get url >"$E/26-task-session-url.txt"
ab snapshot >"$E/27-task-session.txt"

expect_true "the URL names the task and the Builder" grep -q "task=$TASK_ID&.*agent=build" "$E/26-task-session-url.txt"
expect_true "the worktree button shows" grep -q 'button "Open task worktree in' "$E/27-task-session.txt"
expect_no_error_card
