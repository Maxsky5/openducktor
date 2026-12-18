# Browser steps of odt-verify. odt-verify sources this file. Bash 3.2 compatible (macOS /bin/bash).
# Every wait names its step, so a timeout tells which step failed.

# JavaScript conditions for `agent-browser wait --fn`. Looping animations, such as the product scenes
# of the welcome tour, never end, so only finite animations count.
JS_STILL="(element) => element.getAnimations({ subtree: true }).every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)"
JS_TOP_DIALOG="() => [...document.querySelectorAll('[role=dialog]')].pop()"
# A click lands where it should when no view transition runs and the top dialog, if any, is still.
JS_PAGE_STILL="(() => { const d = ($JS_TOP_DIALOG)(); return !document.activeViewTransition && (!d || ($JS_STILL)(d)); })()"
# Visible names, as the accessibility tree builds them from an aria-label or the visible text.
JS_NAME="(text) => (text || '').replace(/\\s+/g, ' ').trim()"
JS_ENABLED_BUTTON="(name) => [...document.querySelectorAll('button')].find((b) => !b.disabled && ($JS_NAME)(b.getAttribute('aria-label') || b.innerText) === name)"
JS_FIELD="(label) => [...document.querySelectorAll('input, textarea')].find((e) => ($JS_NAME)(e.getAttribute('aria-label') || e.labels?.[0]?.innerText) === label)"

# Quotes a value as a JavaScript string.
js_string() {
  local value=${1//\\/\\\\}
  value=${value//\'/\\\'}
  printf "'%s'" "$value"
}

ab() { agent-browser --headed false --session "odt-verify-$RUN" "$@"; }

wait_for() {
  local step=$1
  shift
  ab wait "$@" >/dev/null ||
    fail "Timed out at step: $step. Look at the page: odt-verify browser $RUN screenshot <file>"
}

open_app() {
  ab set viewport 1440 900 >/dev/null || fail "Could not set the browser viewport."
  ab open "$FRONTEND_URL/$1" >/dev/null || fail "Could not open $FRONTEND_URL/$1."
  wait_for "the startup splash leaves" "#openducktor-startup" --state detached
}

# Toasts show at the bottom right, above dialogs, and can cover a dialog button. Some never close by
# themselves. This prints each toast, then clicks its close button, as a user does.
dismiss_toasts() {
  local titles
  titles=$(ab eval "[...document.querySelectorAll('[data-sonner-toast]')].map((t) => t.querySelector('[data-title]')?.textContent.trim() || t.textContent.trim()).join(' | ')") ||
    fail "Could not read the toasts."
  titles=${titles#\"}
  titles=${titles%\"}
  [[ -n $titles ]] || return 0
  info "dismissed toasts: $titles"
  ab eval "document.querySelectorAll('[data-sonner-toast] [data-close-button]').forEach((b) => b.click())" >/dev/null ||
    fail "Could not close the toasts."
  wait_for "the toasts close" --fn "!document.querySelector('[data-sonner-toast]')"
}

# Clicks an enabled button by its accessible name when the page is still and no toast covers it.
press() {
  wait_for "button '$1' is enabled" --fn "!!($JS_ENABLED_BUTTON)($(js_string "$1"))"
  wait_for "the page is still before '$1'" --fn "$JS_PAGE_STILL"
  dismiss_toasts
  ab find role button click --name "$1" --exact >/dev/null || fail "Could not click the button '$1'."
}

# Fills a text field by its label. A field in a dialog takes text only when its dialog is the top
# dialog, holds the focus, shows no loading skeleton (.animate-pulse), and is still. Before that, a
# fill fails with not_editable, because the focus does not move.
fill_field() {
  wait_for "field '$1' takes text" --fn "(() => { const i = ($JS_FIELD)($(js_string "$1")); if (!i) return false; const d = i.closest('[role=dialog]'); return !document.activeViewTransition && (!d || (d === ($JS_TOP_DIALOG)() && d.contains(document.activeElement) && !d.querySelector('.animate-pulse') && ($JS_STILL)(d))); })()"
  ab find label "$1" fill "$2" >/dev/null || fail "Could not fill the field '$1'."
}

# The workspace step fills in the folder name after it renders. A fill before that merges both names.
fill_workspace_name() {
  wait_for "the workspace name gets its default" --fn "!!($JS_FIELD)('Workspace name')?.value"
  fill_field "Workspace name" "$WORKSPACE_NAME"
}

# Counts all workspaces, or the workspaces with the given ID.
count_workspaces() {
  local where=1
  [[ -z ${1:-} ]] || where="workspace_id = '$1'"
  sqlite3 -readonly "$CONFIG_DIR/database.sqlite" "select count(*) from workspaces where $where"
}

cmd_onboard() {
  load_state "$1"
  host_is_ours || fail "Run '$RUN' has no live host. Run: odt-verify doctor $RUN"
  [[ $(count_workspaces) == 0 ]] ||
    fail "Run '$RUN' already has workspaces. Onboarding needs a run started with: odt-verify launch <run> --empty"
  open_app ""
  wait_for "onboarding shows" --text "Set up your local coding workspace"
  press "Configure coding agents"
  press "Continue to notifications"
  press "Continue to workspace"
  fill_field "Open path" "$RUN_DIR/scratch/repo"
  press "Load path"
  press "Choose This Folder"
  press "Skip Git provider setup"
  fill_workspace_name
  press "Continue to models"
  press "Open repository"
  wait_for "the Kanban page opens" --url "**/kanban"
  press "Close"
  wait_for "the welcome tour closes" --fn "!document.querySelector('[role=dialog]')"
  wait_for "the Kanban board shows" --text "Kanban Board"
  ab screenshot "$RUN_DIR/evidence/onboard-kanban.png" >/dev/null || fail "Could not save the screenshot."
  [[ $(count_workspaces) == 1 && $(count_workspaces "$WORKSPACE_NAME") == 1 ]] ||
    fail "The workspaces table has no single row '$WORKSPACE_NAME'. Run: odt-verify db $RUN 'select * from workspaces'"
  ok "workspace '$WORKSPACE_NAME' is open on the Kanban board; screenshot evidence/onboard-kanban.png"
}

cmd_add_scratch() {
  load_state "$1"
  host_is_ours || fail "Run '$RUN' has no live host. Run: odt-verify doctor $RUN"
  [[ $(count_workspaces "$WORKSPACE_NAME") == 0 ]] ||
    fail "Run '$RUN' already has workspace '$WORKSPACE_NAME'."
  open_app kanban
  press "Open repository"
  press "Choose repository folder"
  fill_field "Open path" "$RUN_DIR/scratch/repo"
  press "Load path"
  press "Use this folder"
  press "Skip Git provider setup"
  fill_workspace_name
  press "Continue to models"
  press "Open repository"
  wait_for "the dialog closes" --fn "!document.querySelector('[role=dialog]')"
  wait_for "workspace '$WORKSPACE_NAME' is selected" --fn "[...document.querySelectorAll('button')].some((b) => b.getAttribute('aria-label') === 'New task in $WORKSPACE_NAME')"
  ab screenshot "$RUN_DIR/evidence/add-scratch.png" >/dev/null || fail "Could not save the screenshot."
  [[ $(count_workspaces "$WORKSPACE_NAME") == 1 ]] ||
    fail "The workspaces table has no row '$WORKSPACE_NAME'. Run: odt-verify db $RUN 'select * from workspaces'"
  ok "workspace '$WORKSPACE_NAME' is open; its task worktrees go to $CONFIG_DIR/worktrees/$WORKSPACE_NAME"
}
