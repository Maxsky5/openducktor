# Steps of the runner journeys. odt-verify sources this file. Bash 3.2 compatible (macOS /bin/bash).
# The second runner is the CLI of this checkout with its own config dir, so the host sees it as another
# computer.

RUNNER_PID='' RUNNER_HOME='' RUNNER_NAME=''

# Prints the result of read-only SQL on the database of the second runner.
runner_value() { sqlite3 -readonly "$RUNNER_HOME/runner.sqlite" "$1"; }

# Starts the second runner with the options <args...>.
start_runner() {
  node "$WEB_DIR/dist/cli.js" runner --config-dir "$RUNNER_HOME" "$@" >>"$E/runner.log" 2>&1 &
  RUNNER_PID=$!
}

# Waits until the second runner ended. RUNNER_EXIT gets its exit code.
wait_for_runner_exit() {
  local waited=0
  while is_alive "$RUNNER_PID"; do
    ((waited < STOP_TIMEOUT_S)) || fail "The runner still runs after ${STOP_TIMEOUT_S}s. Read $E/runner.log."
    sleep 1
    waited=$((waited + 1))
  done
  RUNNER_EXIT=0
  wait "$RUNNER_PID" || RUNNER_EXIT=$?
  RUNNER_PID=''
}

# Stops the second runner as Ctrl+C in its terminal does.
stop_runner() {
  kill -INT "$RUNNER_PID" || fail "The runner ended before the stop. Read $E/runner.log."
  wait_for_runner_exit
}

# Deletes the credential of the second runner from the login keychain and stops the runner. It runs at
# the end of the journey, also after a failed step.
remove_runner() {
  local account=''
  if [[ $(uname) == Darwin && -f $RUNNER_HOME/runner.sqlite ]]; then
    account=$(runner_value "select server_id || '/' || runner_id from runner_binding, runner_identity")
  fi
  if [[ -n $account ]]; then
    security delete-generic-password -s "OpenDucktor Runner" -a "$account" >/dev/null 2>&1 ||
      warn "The keychain has no entry 'OpenDucktor Runner' for the account $account."
  fi
  if is_alive "$RUNNER_PID"; then
    stop_runner
  fi
}

# Waits until the runner list of Settings shows the second runner with the status <Online|Offline|Revoked>.
wait_for_runner_status() {
  wait_for "the list shows '$RUNNER_NAME' as $1" --fn "!!($JS_ENABLED_BUTTON)($(js_string "$RUNNER_NAME $1"))"
}

# Picks an entry of the menu of the second runner.
press_runner_menu() {
  press "Manage $1"
  wait_for "the menu shows '$2'" --fn "[...document.querySelectorAll('[role=menuitem]')].some((i) => ($JS_NAME)(i.textContent) === $(js_string "$2"))"
  wait_for "the page is still before '$2'" --fn "$JS_PAGE_STILL"
  ab find role menuitem click --name "$2" --exact >/dev/null || fail "Could not click the menu item '$2'."
}

# Connects a new runner through Settings, Runners and gives it a name that no other runner has. The
# journey reads the command and the token from the dialog, as the user does. RUNNER_NAME gets its name.
connect_runner() {
  local network='' port='' registration token url
  RUNNER_HOME=$RUN_DIR/scratch/runner-$(date +%s)
  mkdir "$RUNNER_HOME"
  trap remove_runner EXIT
  open_app kanban
  press "Settings"
  press "Runners"
  press "Connect runner"
  wait_for "the dialog asks for Remote control or shows the token" --fn "!!($JS_ENABLED_BUTTON)('Enable Remote control') || !!($JS_FIELD)('2. Paste the token')"
  if [[ $(ab eval "!!($JS_ENABLED_BUTTON)('Enable Remote control')") == true ]]; then
    # The runner needs a network address of this computer, and a port that no other host uses.
    read -r network port < <(node -e '
      const { networkInterfaces } = require("node:os");
      const { address } = Object.values(networkInterfaces()).flat().find((a) => a.family === "IPv4" && !a.internal) ?? {};
      const server = require("node:net").createServer();
      if (address) server.listen(0, address, () => { console.log(address, server.address().port); server.close(); });
    ') || true
    [[ -n $port ]] || fail "This computer has no IPv4 network. Connect it to a network."
    press "Advanced"
    fill_field "Local listen address" "$network"
    fill_field "Port" "$port"
    press "Enable Remote control"
  fi
  wait_for "the dialog shows the token" --fn "!!($JS_FIELD)('2. Paste the token')?.value"
  wait_for "the page is still" --fn "$JS_ALL_STILL"
  ab screenshot "$E/runner-registration.png" >/dev/null
  registration=$(eval_text "($JS_TOP_DIALOG)().querySelector('code').textContent") || fail "Could not read the command."
  token=$(eval_text "($JS_FIELD)('2. Paste the token').value") || fail "Could not read the token."
  url=$(sed -n "s/.* runner --server '\([^']*\)' --allow-http$/\1/p" <<<"$registration")
  [[ -n $url ]] || fail "The dialog shows an unexpected command: $registration"
  start_runner --server "$url" --allow-http --token "$token"
  wait_for "the dialog shows the new runner" --text "Runner connected"
  ab screenshot "$E/runner-connected.png" >/dev/null
  press "Set up repositories"
  RUNNER_NAME="Verify runner $(basename "$RUNNER_HOME" | tr -dc 0-9)"
  # Both runners have the name of this computer, so the list adds the start of their IDs.
  press_runner_menu "$(db_value "select r.display_name || case when (select count(*) from runners where display_name = r.display_name) > 1 then ' (' || substr(r.runner_id, 1, 8) || ')' else '' end from runners r where runner_id = $(sql_string "$(runner_value "select runner_id from runner_identity")")")" "Rename"
  fill_field "Runner name" "$RUNNER_NAME"
  press "Save name"
  wait_for_runner_status Online
}

# Turns Remote control off again, so the run listens on no network. Settings must be open.
turn_off_remote_control() {
  press "Remote control"
  press "Enable Remote Control"
  wait_for "Remote control is off" --fn "!!($JS_ENABLED_BUTTON)('Enable Remote Control') && ($JS_ENABLED_BUTTON)('Enable Remote Control').getAttribute('aria-checked') === 'false'"
}

link_scratch_checkout() {
  other_repo=$RUN_DIR/scratch/repo-$(date +%s)
  git clone -q "$REPO_DIR" "$other_repo" || fail "Could not copy the scratch repository."
  press "Link repository $WORKSPACE_NAME"
  fill_field "Open path" "$other_repo"
  press "Load path"
  press "Link folder"
  wait_for "the link dialog closes" --fn "document.querySelectorAll('[role=dialog]').length === 1"
}

# Link the scratch repository to a new runner. The terminal journey checks the path in other_repo.
open_linked_draft() {
  ensure_scratch_workspace
  connect_runner
  link_scratch_checkout

  open_board "$WORKSPACE_NAME"
  press "More actions for $WORKSPACE_NAME"
  press "New session"
  wait_for "the draft page opens" --url "**/sessions?*draft=*"
}

# The label of the runner list is another element, which press does not read.
choose_draft_runner() {
  local option="[...document.querySelectorAll('[role=option]')].find((option) => option.textContent.includes($(js_string "$RUNNER_NAME")))"
  ab find role button click --name "Runner" --exact >/dev/null || fail "Could not open the runner list."
  wait_for "the runner list shows '$RUNNER_NAME'" --fn "!!$option"
  ab eval "$option.click()" >/dev/null || fail "Could not choose '$RUNNER_NAME'."
}
