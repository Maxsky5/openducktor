# Journey runner-default-action: give an action of one runner to all runners and make it the default.
# Proves that each runner then has the action with the same ID and shows the same default.
ensure_scratch_workspace
local_runner=$(db_value "select display_name from runners where kind = 'embedded'")
connect_runner
link_scratch_checkout

# Selects a runner of the list by its name and opens its settings of the repository.
open_runner_repository() {
  press "$1 Online"
  press "Configure $WORKSPACE_NAME"
  wait_for "the actions show" --text "Repository actions"
}
close_runner_repository() {
  press "Close"
  wait_for "the repository dialog closes" --fn "document.querySelectorAll('[role=dialog]').length === 1"
}
add_runner_action() {
  press "Add action"
  fill_field "Name" "$1"
  fill_field "Command" "true"
  press "Save action"
  wait_for "the list shows '$1'" --fn "!!document.querySelector($(js_string "[aria-label=\"Edit $1\"]"))"
}
# The name of the default action in the open dialog.
shown_default() {
  eval_text "document.querySelector('[role=img][aria-label\$=\" is the default action\"]')?.getAttribute('aria-label').replace(' is the default action', '') ?? 'none'"
}
workspace_actions() {
  db_value "select group_concat(name, ', ') from (select name from workspace_actions where workspace_id = '$WORKSPACE_NAME' and name like '% $id' order by position)"
}

id=$(date +%s)
open_runner_repository "$local_runner"
add_runner_action "One $id"
add_runner_action "Two $id"
expect_equal "workspace actions before the move" "" "$(workspace_actions)"
press "Set Two $id as default"
wait_for "the dialog asks to use the action on all runners" --text "Use Two $id on all runners?"
wait_for "the page is still" --fn "$JS_ALL_STILL"
ab screenshot "$E/01-use-on-all-runners.png" >/dev/null
press "Use and set as default"
wait_for "'Two' is the default" --fn "!!document.querySelector($(js_string "[aria-label=\"Two $id is the default action\"]"))"
press "Use One $id on all runners"
wait_for "no action is only on this runner" --fn "!document.querySelector('[aria-label^=\"Use \"][aria-label\$=\" on all runners\"]')"
ab screenshot "$E/02-local-runner.png" >/dev/null
expect_equal "workspace actions after the move" "Two $id, One $id" "$(workspace_actions)"
expect_equal "default action of the first runner" "Two $id" "$(shown_default)"
close_runner_repository

open_runner_repository "$RUNNER_NAME"
wait_for "the second runner has the actions" --fn "!!document.querySelector($(js_string "[aria-label=\"Customize One $id\"]"))"
ab screenshot "$E/03-second-runner.png" >/dev/null
expect_equal "default action of the second runner" "Two $id" "$(shown_default)"
close_runner_repository

open_app kanban
press "Settings"
press "Runners"
open_runner_repository "$local_runner"
expect_equal "default action of the first runner after Settings opens again" "Two $id" "$(shown_default)"
close_runner_repository
turn_off_remote_control
