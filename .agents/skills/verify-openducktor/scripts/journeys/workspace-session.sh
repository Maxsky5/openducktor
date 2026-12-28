# Journey workspace-session: open the most recent workspace session of a seeded workspace from the
# sidebar. Proves that its transcript loads from the saved working directory. Opening a session
# attaches its runtime thread to the run, so the journey picks a workspace whose newest session has
# been idle for an hour and does not use Codex: a Codex thread takes one writer, which would lock out
# the user and parallel runs. A W that the user set gets the same checks.
requested=${W:-} filter=''
[[ -z $requested ]] || filter="and w.workspace_name = $(sql_string "$requested")"
activity='coalesce(s.last_activity_at_ms, s.created_at_ms)'
W=$(db_value "select w.workspace_name from workspace_sessions s join workspaces w on w.workspace_id = s.workspace_id
  where w.closed = 0 and s.archived_at_ms is null and w.workspace_id != $(sql_string "$WORKSPACE_NAME") $filter
    and s.runtime_kind != 'codex' and $activity < (strftime('%s', 'now') - 3600) * 1000
    and $activity = (select max(coalesce(s2.last_activity_at_ms, s2.created_at_ms)) from workspace_sessions s2
      where s2.workspace_id = s.workspace_id and s2.archived_at_ms is null)
  order by $activity desc limit 1")
if [[ -z $W && -n $requested ]]; then
  fail "The newest workspace session of '$requested' is not idle for an hour, or uses Codex. Set W to another workspace."
fi
[[ -n $W ]] || fail "No seeded workspace has a newest workspace session that was idle for an hour and does not use Codex. Set W to a workspace name."
info "workspace: $W (set W to choose another)"
open_board "$W"
ab snapshot -i >"$E/20-sidebar.txt"
session=$(sed -n '/region "Recent"/,$p' "$E/20-sidebar.txt" | grep -F ", Workspace session, $W, " | sed -n 's/.*button "\([^"]*\)".*/\1/p' | sed -n 1p)
[[ -n $session ]] || fail "The Recent group of the sidebar shows no workspace session of '$W'. Read $E/20-sidebar.txt."
info "session: $session"
# Recent leaves out a running session and a session that needs the user, so its first session can be
# an older one than the newest. Each session of the workspace is older than the newest, so only the
# runtime needs a check here.
[[ $session != *", Codex runtime"* ]] || fail "The first workspace session of '$W' in Recent uses Codex. Set W to another workspace."
ab find role button hover --name "$session" --exact >/dev/null || fail "Could not hover the session row."
wait_for "the session preview opens" --fn "!!document.querySelector('[data-slot=popover-content][data-state=open]')"
ab eval "window.sessionPreview = document.querySelector('[data-slot=popover-content]'); true" >/dev/null
for action in 'Snooze session' 'Archive session'; do
  ab hover "li:has([data-session-row][aria-expanded=true]) button[aria-label=\"$action\"]" >/dev/null || fail "Could not hover '$action'."
  wait_for "the tooltip of '$action' shows" --fn "document.querySelector('[role=tooltip]')?.textContent === '$action'"
  # Stay on the button beyond the 240 ms close delay of the preview.
  ab wait 300 >/dev/null
  expect_equal "the same preview stays open over '$action'" open "$(eval_text "window.sessionPreview.isConnected && window.sessionPreview.dataset.state")"
done
ab eval "delete window.sessionPreview" >/dev/null
ab screenshot "$E/20-row-actions.png" >/dev/null
ab press Escape >/dev/null
wait_for "Escape dismisses the tooltip and preview" --fn "!document.querySelector('[role=tooltip], [data-slot=popover-content]')"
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
