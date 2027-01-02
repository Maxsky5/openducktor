# Journey no-project-draft: change the draft of a new session from verify-scratch to No project and
# back. Proves that the draft of No project has no repository options, that Files opens only after the
# first message, and that a draft creates no workspace on the host. It sends no message, so it bills
# no model usage.
count_no_project() { count_workspaces openducktor-no-project; }
JS_OPTIONS="document.querySelector('[role=region][aria-label=\"Session options\"], section[aria-label=\"Session options\"]')"
select_draft_workspace() {
  press "Workspace: $1"
  wait_for "the workspace list shows '$2'" --fn "[...document.querySelectorAll('[role=option]')].some((option) => option.textContent.includes($(js_string "$2")))"
  wait_for "the page is still" --fn "$JS_PAGE_STILL"
  ab find role option click --name "$2" >/dev/null || fail "Could not select '$2'."
  wait_for "the draft moves to '$2'" --fn "!!($JS_ENABLED_BUTTON)($(js_string "Workspace: $2"))"
}
ensure_scratch_workspace
before=$(count_no_project)

open_board "$WORKSPACE_NAME"
press "More actions for $WORKSPACE_NAME"
press "New session"
wait_for "the draft shows its target branch" --fn "$JS_OPTIONS?.innerText.includes('Target branch')"

select_draft_workspace "$WORKSPACE_NAME" "No project"
wait_for "the repository options leave" --fn "!/Target branch|Work location/.test($JS_OPTIONS?.innerText ?? 'Target branch')"
press "Show right panel"
wait_for "Files tells when it opens" --text "Files and terminals open after the first message."
ab screenshot "$E/01-no-project-draft.png" >/dev/null
expect_equal "No project workspaces on the host" "$before" "$(count_no_project)"

select_draft_workspace "No project" "$WORKSPACE_NAME"
wait_for "the target branch is back" --fn "$JS_OPTIONS?.innerText.includes('Target branch')"
ab screenshot "$E/02-repository-draft.png" >/dev/null
press "Discard"
wait_for "the draft page closes" --fn "!location.search.includes('draft=')"
