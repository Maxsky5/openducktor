# Journey runner-transfer: move an isolated scratch chat out and back in the same dialog.
# See features/runners.md for the two-runner fixture. The app removes the source worktree.
[[ -n ${SESSION_ID:-} ]] || fail "Set SESSION_ID to an imported verify-scratch OpenCode chat."
session_filter="workspace_id = $(sql_string "$WORKSPACE_NAME") and id = $(sql_string "$SESSION_ID") and runtime_kind = 'opencode'"
session_value() { db_value "select $1 from workspace_sessions where $session_filter"; }
native_id=$(session_value external_session_id)
[[ -n $native_id ]] || fail "No such verify-scratch OpenCode chat."
source_id=$(session_value runner_id)
[[ $(session_value working_directory) == "$CONFIG_DIR/worktrees/verify-scratch/workspace-sessions/"* ||
   $(session_value working_directory) == "$REPO_DIR" ]] || fail "Start with a chat on this run's embedded runner."

OPENCODE_DB="$RUN_DIR/scratch/target-$(date +%s).db" connect_runner
other_id=$(runner_value "select runner_id from runner_identity")
link_scratch_checkout

open_app "sessions?workspace=$WORKSPACE_NAME&kind=workspace&session=$SESSION_ID"
press "Move to another runner"

# The confirmation keeps its controls mounted behind the loading screen.
transfer_button="(name) => { const button = ($JS_ENABLED_BUTTON)(name); return !!button && !button.closest('[inert]'); }"
move_chat() {
  local step=$1 target=$2 home=$3 name folder review
  name=$(db_value "select display_name from runners where runner_id = $(sql_string "$target")")
  folder=$(session_value working_directory)
  [[ $folder == "$REPO_DIR" || $folder == "$RUN_DIR/scratch/"*/worktrees/verify-scratch/workspace-sessions/* ]] ||
    fail "The source folder is outside this run."
  wait_for "the destination $name is available" --fn "($transfer_button)('Move session') || ($transfer_button)($(js_string "$name"))"
  if [[ $(ab eval "($transfer_button)($(js_string "$name"))") == true ]]; then
    press "$name"
  fi
  wait_for "the move is ready" --fn "($transfer_button)('Move session')"
  press "Folder paths"
  wait_for "both paths are available to copy" --fn "($transfer_button)('Copy source path') && ($transfer_button)('Copy destination path') && $JS_PAGE_STILL"
  review=$(eval_text "($JS_TOP_DIALOG)().innerText")
  printf '%s\n' "$review" | tee "$E/$step-review.txt"
  [[ $review == *"$folder"* && $review == *"$name"* && $review == *"$home/worktrees/verify-scratch/workspace-sessions/"* ]] ||
    fail "The review does not show the expected scratch move."
  ab screenshot "$E/$step-before.png" >/dev/null
  press "Folder paths"
  wait_for "the paths collapse" --fn "($JS_ENABLED_BUTTON)('Folder paths')?.getAttribute('aria-expanded') === 'false' && $JS_PAGE_STILL"
  press "Move session"
  wait_for "the dialog shows the new owner '$name'" --timeout 20000 --fn "($JS_TOP_DIALOG)()?.innerText.includes($(js_string "Moved to $name")) && !!($JS_ENABLED_BUTTON)('Close') && ($JS_TOP_DIALOG)().innerText.includes('Move again')"
  ab screenshot "$E/$step-after.png" >/dev/null
  expect_equal "saved runner after $step" "$target" "$(session_value runner_id)"
  expect_equal "native session after $step" "$native_id" "$(session_value external_session_id)"
  expect_equal "transfer cleanup after $step" 0 "$(db_value 'select count(*) from runner_transfers')"
}
move_chat outbound "$other_id" "$RUNNER_HOME"
move_chat return "$source_id" "$CONFIG_DIR"
ab press Escape >/dev/null || fail "Could not close the move dialog."
wait_for "the dialog closes" --fn "!document.querySelector('[role=dialog]')"
stop_runner
press "Settings"
turn_off_remote_control
