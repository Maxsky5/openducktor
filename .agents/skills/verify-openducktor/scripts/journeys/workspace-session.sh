# Journey workspace-session: open the most recent workspace session of a seeded workspace from the
# sidebar. Proves that its transcript loads from the saved working directory. It only reads.
if [[ -z ${W:-} ]]; then
  W=$(db_value "select w.workspace_name from workspace_sessions s join workspaces w on w.workspace_id = s.workspace_id
    where w.closed = 0 and s.archived_at_ms is null and w.workspace_id != $(sql_string "$WORKSPACE_NAME")
    order by s.last_activity_at_ms desc limit 1")
  [[ -n $W ]] || fail "No seeded workspace has a workspace session. Launch a seeded run, or set W to a workspace name."
  info "workspace: $W (set W to choose another)"
fi
open_board "$W"
ab snapshot -i >"$E/20-sidebar.txt"
session=$(sed -n '/region "Recent"/,$p' "$E/20-sidebar.txt" | sed -n 's/.*button "\([^"]*, Workspace session, [^"]*\)".*/\1/p' | sed -n 1p)
[[ -n $session ]] || fail "The Recent group of the sidebar shows no workspace session. Read $E/20-sidebar.txt."
info "session: $session"
press "$session"
wait_for "the session page opens" --url "**/sessions?*session=*"
wait_for "the transcript shows the user message and a reply" --fn "document.querySelectorAll('main article').length >= 2"
ab screenshot "$E/21-session.png" >/dev/null
ab get url >"$E/22-session-url.txt"
session_id=$(sed -n 's/.*session=\([^&]*\).*/\1/p' "$E/22-session-url.txt")
directory=$(db_value "select working_directory from workspace_sessions where id = $(sql_string "$session_id")")
printf '%s\n' "$directory" >"$E/23-session-row.txt"

expect_true "the session row exists" test -n "$directory"
expect_true "its working directory exists" test -d "$directory"
expect_equal "unavailable-transcript error on the page" "false" "$(ab eval "document.body.innerText.includes('session is unavailable')")"
