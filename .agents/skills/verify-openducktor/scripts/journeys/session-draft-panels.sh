# Journey session-draft-panels: open both panels on the draft page of a new session in
# verify-scratch, run a command in its terminal, reload, and discard the draft. Proves the folder of
# the terminal, that the command survives a reload, and that Discard stops it. It sends no message,
# so it bills no model usage.
ensure_scratch_workspace
JS_TERMINAL_TAB="[...document.querySelectorAll('main [role=tab]')].some((tab) => tab.closest('[data-panel]')?.id.includes('terminal'))"
# A unique time finds the command of this try in the process list.
sleep_time="1$(date +%H%M%S)"
running_command() { pgrep -f "^sleep $sleep_time\$" || true; }

open_board "$WORKSPACE_NAME"
press "More actions for $WORKSPACE_NAME"
press "New session"
wait_for "the draft page opens" --url "**/sessions?*draft=*"
press "Show right panel"
press "Show bottom panel"
wait_for "a terminal starts in the empty bottom panel" --fn "$JS_TERMINAL_TAB"
wait_for "the terminal shows its screen" .xterm-screen
ab click .xterm-screen >/dev/null || fail "Could not focus the terminal."
ab keyboard type "pwd > '$E/02-folder.txt'; sleep $sleep_time" >/dev/null || fail "Could not type the command."
ab press Enter >/dev/null
for _ in $(seq 20); do [[ -n $(running_command) ]] && break; sleep 0.5; done
pid=$(running_command)
[[ -n $pid ]] || fail "The command did not start in the terminal of the draft within 10 s."
ab screenshot "$E/01-draft-panels.png" >/dev/null
expect_equal "folder of the draft terminal" "$REPO_DIR" "$(cat "$E/02-folder.txt")"

ab reload >/dev/null
wait_for "the app starts again" "#openducktor-startup" --state detached
wait_for "the terminal tab shows after the reload" --fn "$JS_TERMINAL_TAB"
expect_true "the right panel shows after the reload" test "$(ab eval "!!($JS_ENABLED_BUTTON)('Hide right panel')")" = true
expect_equal "process of the command after the reload" "$pid" "$(running_command)"
ab screenshot "$E/03-after-reload.png" >/dev/null

press "Discard"
wait_for "the discard question names the running command" --text "This stops 1 running command."
ab screenshot "$E/04-discard.png" >/dev/null
press "Discard draft"
wait_for "the draft page closes" --fn "!location.search.includes('draft=')"
expect_equal "process of the command after the discard" "" "$(running_command)"
