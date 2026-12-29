# Checks of odt-verify journeys. odt-verify sources this file. Bash 3.2 compatible (macOS /bin/bash).
# A journey prints one OK or FAIL line for each check. A step that cannot go on fails at once.

JOURNEY_FAILURES=0

# Prints the result of read-only SQL on the host database.
db_value() { sqlite3 -readonly "$CONFIG_DIR/database.sqlite" "$1"; }

# Prints a value of a JSON file: `json_value <file> <JavaScript expression of d>`.
json_value() { node -e 'const d = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")); console.log(eval(process.argv[2]))' "$1" "$2"; }

check_passed() { ok "$1"; }
check_missed() {
  check_failed "$1"
  JOURNEY_FAILURES=$((JOURNEY_FAILURES + 1))
}

# expect_equal <what> <expected> <actual>
expect_equal() {
  if [[ $3 == "$2" ]]; then
    check_passed "$1: $3"
  else
    check_missed "$1: expected '$2', got '$3'"
  fi
}

# expect_true <what> <command...>
expect_true() {
  local what=$1
  shift
  if "$@"; then
    check_passed "$what"
  else
    check_missed "$what"
  fi
}

# True when the snapshot <file> shows <text> inside the region named <region>.
snapshot_region_has() {
  awk -v region="region \"$2\"" -v text="$3" '
    index($0, region) { inside = 1; next }
    inside && /region "/ { inside = 0 }
    inside && index($0, text) { found = 1 }
    END { exit found ? 0 : 1 }' "$1"
}

# The seeded workspace with the most open tasks, unless W names one.
pick_seeded_workspace() {
  [[ -z ${W:-} ]] || return 0
  W=$(db_value "select w.workspace_name from workspaces w join tasks t on t.workspace_id = w.workspace_id
    where w.closed = 0 and t.status != 'closed' and w.workspace_id != $(sql_string "$WORKSPACE_NAME")
    group by w.workspace_id order by count(*) desc limit 1")
  [[ -n $W ]] || fail "No seeded workspace has an open task. Launch a seeded run, or set W to a workspace name."
  info "workspace: $W (set W to choose another)"
}

# Opens the Kanban board of workspace <name>.
open_board() {
  open_app kanban
  press "$1"
  wait_for "the board of '$1' shows" --fn "!!($JS_ENABLED_BUTTON)($(js_string "New task in $1"))"
  open_without_trusting
}

# Opens New task in workspace $1 and goes to its details step with the Task type. A workspace with
# more than one workflow asks for one first, and the default stays.
open_new_task_details() {
  press "New task in $1"
  press "Task Standard implementation work item."
  wait_for "the workflow or the details step shows" --fn "!!document.querySelector('[role=radiogroup][aria-label=Workflows], [contenteditable=true]')"
  if [[ $(ab eval "!!document.querySelector('[role=radiogroup][aria-label=Workflows]')") == true ]]; then
    press "Continue"
  fi
  wait_for "the description editor shows" '[contenteditable="true"]'
}

# Opens Edit task for the task titled $1 from its card on the board.
open_edit_task() {
  press "Open details for $1"
  press "Edit"
  wait_for "the Edit task dialog shows" --fn "[...document.querySelectorAll('h2')].some((h) => h.textContent === 'Edit task')"
}

# The session page shows a host error of the session as an error card.
expect_no_error_card() {
  local errors
  errors=$(ab eval "[...document.querySelectorAll('main article[data-notification-attention-kind=error]')].map((a) => a.innerText.replace(/\\s+/g, ' ').trim()).join(' | ')")
  expect_equal "error cards in the session" "\"\"" "$errors"
  [[ $errors != *"already has an active writer"* ]] ||
    info "Another app or run holds the Codex thread of this session. That is not an app bug: set W to another workspace, or stop the other run."
}

ensure_scratch_workspace() {
  [[ $(count_workspaces "$WORKSPACE_NAME") == 1 ]] || cmd_add_scratch
}
