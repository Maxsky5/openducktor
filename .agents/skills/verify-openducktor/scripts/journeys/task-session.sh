# Journey task-session: open the Builder session of a seeded task from its details sheet.
# Proves the transcript and the branch changes of the task worktree. Opening a session attaches its
# runtime thread to the run, so the journey takes a session that was idle for an hour and does not use
# Codex: a Codex thread takes one writer, which would lock out the user and parallel runs.
# The task must have a unique title for its details button, the built-in workflow, whose build step
# is `Builder`, and a branch with changes against its target for the count of `Branch changes`. The
# checked session is the newest Builder session of the task, because the `Builder` step opens it.
pick_task() {
  local workspace task directory target title filter=''
  [[ -z ${W:-} ]] || filter="and w.workspace_name = $(sql_string "$W")"
  while IFS='|' read -r workspace task directory target title; do
    [[ -d $directory ]] && has_branch_changes "$directory" "$target" || continue
    W=$workspace TASK_ID=$task TITLE=$title
    return 0
  done < <(db_value "select w.workspace_name, t.id, s.working_directory,
      coalesce(nullif(t.target_remote, ''), 'origin') || '/' || coalesce(nullif(t.target_branch, ''), w.default_target_branch), t.title
    from task_sessions s
    join tasks t on t.workspace_id = s.workspace_id and t.id = s.task_id
    join workspaces w on w.workspace_id = t.workspace_id
    where w.closed = 0 and t.status != 'closed' and s.role = 'build' and s.runtime_kind != 'codex' $filter
      and t.workflow_id = 'openducktor-spec-plan-build'
      and s.started_at_ms = (select max(s2.started_at_ms) from task_sessions s2
        where s2.workspace_id = s.workspace_id and s2.task_id = s.task_id and s2.role = 'build')
      and s.last_activity_at_ms < (strftime('%s', 'now') - 3600) * 1000
      and (select count(*) from tasks t2 where t2.workspace_id = t.workspace_id and t2.title = t.title and t2.status != 'closed') = 1
    order by s.last_activity_at_ms desc")
  fail "No open seeded task fits: an idle Builder session that is not Codex, a unique title, the built-in workflow, and branch changes in a worktree on disk."
}
# True when the worktree <dir> has commits against the target ref <ref>. git exits with 1 for changes.
has_branch_changes() {
  local status=0
  git -C "$1" diff --quiet "$2..." 2>/dev/null || status=$?
  [[ $status == 1 ]]
}
pick_task
info "task: $TASK_ID $TITLE ($W, set W to choose another workspace)"

open_board "$W"
wait_for "the card shows" --text "$TITLE"
press "Open details for $TITLE"
press "Builder"
wait_for "the Builder session opens" --url "**/sessions?*kind=task*"
wait_for "the transcript shows" --fn "document.querySelectorAll('main article').length >= 2"
wait_for "the branch changes get their count" --fn "[...document.querySelectorAll('[role=tab]')].some((t) => t.textContent.startsWith('Branch changes') && t.querySelector('[aria-label\$=\" files\"], [aria-label\$=\" file\"]'))"
wait_for "the page is still" --fn "$JS_ALL_STILL"
ab screenshot "$E/25-task-session.png" >/dev/null
ab get url >"$E/26-task-session-url.txt"
ab snapshot >"$E/27-task-session.txt"

expect_true "the URL names the task and the Builder" grep -q "task=$TASK_ID&.*agent=build" "$E/26-task-session-url.txt"
expect_true "the worktree button shows" grep -q 'button "Open task worktree in' "$E/27-task-session.txt"
expect_no_error_card
