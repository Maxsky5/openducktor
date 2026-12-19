# Journey workspace-session: open the most recent workspace session of a seeded workspace from the
# sidebar. Proves that its transcript loads from the saved working directory. Opening a session
# attaches its runtime thread to the run, so the journey picks a workspace whose newest session has
# been idle for an hour and does not use Codex: a Codex thread takes one writer, which would lock out
# the user and parallel runs.
if [[ -z ${W:-} ]]; then
  W=$(db_value "select w.workspace_name from workspace_sessions s join workspaces w on w.workspace_id = s.workspace_id
    where w.closed = 0 and s.archived_at_ms is null and w.workspace_id != $(sql_string "$WORKSPACE_NAME")
      and s.runtime_kind != 'codex' and s.last_activity_at_ms < (strftime('%s', 'now') - 3600) * 1000
      and s.last_activity_at_ms = (select max(s2.last_activity_at_ms) from workspace_sessions s2
        where s2.workspace_id = s.workspace_id and s2.archived_at_ms is null)
    order by s.last_activity_at_ms desc limit 1")
  [[ -n $W ]] || fail "No seeded workspace has a newest workspace session that was idle for an hour and does not use Codex. Set W to a workspace name."
  info "workspace: $W (set W to choose another)"
fi
open_board "$W"
ab snapshot -i >"$E/20-sidebar.txt"
session=$(sed -n '/region "Recent"/,$p' "$E/20-sidebar.txt" | sed -n 's/.*button "\([^"]*, Workspace session, [^"]*\)".*/\1/p' | sed -n 1p)
[[ -n $session ]] || fail "The Recent group of the sidebar shows no workspace session. Read $E/20-sidebar.txt."
info "session: $session"
press "$session"
wait_for "the session page opens" --url "**/sessions?*session=*"
wait_for "the transcript or an unavailable-transcript error shows" --fn "document.querySelectorAll('main article').length >= 2 || document.body.innerText.includes('session is unavailable')"
if [[ $(ab eval "document.body.innerText.includes('session is unavailable')") == true ]]; then
  ab screenshot "$E/21-session.png" >/dev/null
  fail "The runtime has no transcript of '$session' any more (for example, Claude deletes old transcripts). This is data, not an app bug: set W to a workspace with a newer session."
fi
wait_for "the page is still" --fn "$JS_ALL_STILL"
ab screenshot "$E/21-session.png" >/dev/null
ab get url >"$E/22-session-url.txt"
session_id=$(sed -n 's/.*session=\([^&]*\).*/\1/p' "$E/22-session-url.txt")
directory=$(db_value "select working_directory from workspace_sessions where id = $(sql_string "$session_id")")
printf '%s\n' "$directory" >"$E/23-session-row.txt"

expect_true "the session row exists" test -n "$directory"
expect_true "its working directory exists" test -d "$directory"
expect_no_error_card
