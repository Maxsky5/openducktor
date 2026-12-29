# Journey session-draft-runner: connect a second runner, link verify-scratch to a folder on it, run a
# command in the terminal of a new session draft, and move the draft to the second runner. Proves that
# the move asks first and stops the command, that the next terminal opens in the folder of the second
# runner, and that a stopped runner keeps the draft. It sends no message, so it bills no model usage.
ensure_scratch_workspace
connect_runner
other_repo=$RUN_DIR/scratch/repo-$(date +%s)
git clone -q "$REPO_DIR" "$other_repo" || fail "Could not copy the scratch repository."
press "Link repository $WORKSPACE_NAME"
fill_field "Open path" "$other_repo"
press "Load path"
press "Link folder"
wait_for "the link dialog closes" --fn "document.querySelectorAll('[role=dialog]').length === 1"

JS_TERMINAL_TAB="[...document.querySelectorAll('main [role=tab]')].some((tab) => tab.closest('[data-panel]')?.id.includes('terminal'))"
JS_RUNNER_OPTION="[...document.querySelectorAll('[role=option]')].find((option) => option.textContent.includes($(js_string "$RUNNER_NAME")))"
# A unique time finds the command of this try in the process list.
sleep_time="1$(date +%H%M%S)"
running_command() { pgrep -f "^sleep $sleep_time\$" || true; }
# Writes the folder of the terminal in <file>, then keeps a command running.
run_command_in_terminal() {
  wait_for "a terminal starts in the bottom panel" --fn "$JS_TERMINAL_TAB"
  wait_for "the terminal shows its screen" .xterm-screen
  ab click .xterm-screen >/dev/null || fail "Could not focus the terminal."
  ab keyboard type "pwd > '$1'; sleep $sleep_time" >/dev/null || fail "Could not type the command."
  ab press Enter >/dev/null
  for _ in $(seq 20); do [[ -n $(running_command) ]] && return 0; sleep 0.5; done
  fail "The command did not start in the terminal of the draft within 10 s."
}

open_board "$WORKSPACE_NAME"
press "More actions for $WORKSPACE_NAME"
press "New session"
wait_for "the draft page opens" --url "**/sessions?*draft=*"
press "Show bottom panel"
run_command_in_terminal "$E/70-first-folder.txt"
expect_equal "folder of the first terminal" "$REPO_DIR" "$(cat "$E/70-first-folder.txt")"

# The label of the runner list is another element, which `press` does not read.
ab find role button click --name "Runner" --exact >/dev/null || fail "Could not open the runner list."
wait_for "the runner list shows '$RUNNER_NAME'" --fn "!!$JS_RUNNER_OPTION"
ab eval "$JS_RUNNER_OPTION.click()" >/dev/null || fail "Could not choose '$RUNNER_NAME'."
wait_for "the app asks before it closes the terminal" --text "1 terminal runs a command"
ab screenshot "$E/71-move-question.png" >/dev/null
press "Close tabs"
wait_for "the empty panel offers a tab" '[aria-label="Open a tab"]'
expect_equal "process of the command after the move" "" "$(running_command)"
ab find role button click --name "Terminal" --exact >/dev/null || fail "Could not start a terminal on '$RUNNER_NAME'."
run_command_in_terminal "$E/72-second-folder.txt"
ab screenshot "$E/72-second-runner.png" >/dev/null
expect_equal "folder of the terminal on the second runner" "$other_repo" "$(cat "$E/72-second-folder.txt")"

stop_runner
wait_for "the draft tells that its runner is offline" --text "Reconnect $RUNNER_NAME to continue."
ab screenshot "$E/73-runner-offline.png" >/dev/null
press "Discard"
wait_for "the draft page closes" --fn "!location.search.includes('draft=')"
check_passed "the user can discard a draft whose runner is offline"
press "Settings"
turn_off_remote_control
