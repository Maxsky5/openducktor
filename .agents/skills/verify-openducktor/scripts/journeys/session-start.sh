# Journey session-start: start a workspace session in verify-scratch and get a reply from a real
# agent. Proves the session row, its working directory in the scratch repository, and the reply.
# It bills real model usage, so `journey all` skips it. Run it only with the user's approval, and
# set MODEL to the name of a cheap model in the model picker, for example MODEL="Haiku 5.5".
[[ -n ${MODEL:-} ]] ||
  fail "Set MODEL to the name of a model in the model picker, such as \"Haiku 5.5\". This journey bills real usage: ask the user which model to use."
ensure_scratch_workspace
before=$(db_value "select count(*) from workspace_sessions where workspace_id = $(sql_string "$WORKSPACE_NAME")")

open_board "$WORKSPACE_NAME"
press "More actions for $WORKSPACE_NAME"
press "New session"
wait_for "the message composer shows" --fn "!!document.querySelector('[role=combobox][aria-label=\"Message composer\"]')"
# The picker reads "Select model, Loading models..." until the runtimes list their models.
JS_PICKER_NAME="[...document.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') || '').find((n) => n.startsWith('Select model,')) || ''"
wait_for "the model picker loads its models" --fn "(() => { const name = $JS_PICKER_NAME; return name !== '' && !name.includes('Loading'); })()"
press "$(eval_text "$JS_PICKER_NAME")"
fill_field "Search models" "$MODEL"
press "Select $MODEL model"
# The picker stays open after a choice, over the composer.
ab press Escape >/dev/null
wait_for "the model picker closes" --fn "!document.querySelector('input[aria-label=\"Search models\"]')"
ab click '[role=combobox][aria-label="Message composer"]' >/dev/null || fail "Could not click the message composer."
ab keyboard type "Read the letters E N O D backwards and reply with that word in capital letters only." >/dev/null ||
  fail "Could not type the message."
ab screenshot "$E/30-new-session.png" >/dev/null
press "Send message"
wait_for "the session page opens" --url "**/sessions?*session=*"
ab wait --timeout 180000 --fn "(document.querySelector('main')?.innerText || '').includes('DONE')" >/dev/null ||
  fail "Timed out at step: the agent replies DONE within 180 s. Look at the page: odt-verify browser $RUN screenshot <file>"
ab screenshot "$E/31-reply.png" >/dev/null
ab get url >"$E/32-session-url.txt"
session_id=$(sed -n 's/.*session=\([^&]*\).*/\1/p' "$E/32-session-url.txt")
row=$(db_value "select runtime_kind || '|' || working_directory from workspace_sessions where id = $(sql_string "$session_id")")
printf '%s\n' "$row" >"$E/33-session-row.txt"

expect_equal "workspace sessions of $WORKSPACE_NAME" "$((before + 1))" "$(db_value "select count(*) from workspace_sessions where workspace_id = $(sql_string "$WORKSPACE_NAME")")"
expect_true "the session row exists" test -n "$row"
expect_true "the session works in the scratch repository, not a real one" test "${row#*|}" = "$REPO_DIR"
