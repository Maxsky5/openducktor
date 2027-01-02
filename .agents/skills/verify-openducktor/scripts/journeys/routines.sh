# Journey routines: create, pause, and delete a Routine of verify-scratch on the Routines page.
# Proves the saved rows. The Routine is due in 2099, so no session starts and nothing is billed.
ensure_scratch_workspace
name="Verify $(date +%s)"
routine_value() { db_value "select $1 from routines where name = $(sql_string "$name")"; }
row_has() { printf '[...document.querySelectorAll("li")].some((row) => row.textContent.includes(%s) && row.textContent.includes(%s))' "$(js_string "$name")" "$(js_string "$1")"; }
open_row_menu_item() {
  press "Actions for $name"
  wait_for "the menu shows $1" --fn "[...document.querySelectorAll('[role=menuitem]')].some((item) => item.textContent === $(js_string "$1")) && $JS_PAGE_STILL"
  ab find role menuitem click --name "$1" --exact >/dev/null
}

open_app "routines?workspace=$WORKSPACE_NAME"
press "New Routine"
fill_field "Name" "$name"
ab click "[role=dialog] [data-composer-editor]" >/dev/null
ab keyboard type "$" >/dev/null
wait_for "the skill menu shows" --fn "!!document.querySelector('[role=listbox] [role=option]')"
ab screenshot "$E/01-menu.png" >/dev/null
# The scroll area of the dialog must not cut the menu, so each of its corners is on the screen.
expect_equal "the whole menu is visible" true "$(eval_text "(() => { const list = document.querySelector('[role=listbox]'); const { left, right, top, bottom } = list.getBoundingClientRect(); return [[left + 20, top + 4], [right - 20, bottom - 4]].every(([x, y]) => list.contains(document.elementFromPoint(x, y))); })()")"
ab press Backspace >/dev/null
ab keyboard type "List the open tasks." >/dev/null
press "Once"
fill_field "Date" "2099-06-01"
fill_field "Time" "22:30"
wait_for "the next run shows" --text "Next run: Jun 1, 2099 at 22:30"
ab screenshot "$E/02-form.png" >/dev/null
press "Create Routine"
wait_for "the row of '$name' shows its next run" --fn "$(row_has "Jun 1, 2099 at 22:30")"
ab screenshot "$E/03-list.png" >/dev/null
expect_equal "saved prompt" "List the open tasks." "$(routine_value prompt)"
expect_equal "saved date" "2099-06-01T22:30" "$(routine_value "json_extract(schedule, '$.localDateTime')")"
expect_equal "the Routine has a next due time" 1 "$(routine_value "next_run_at_ms is not null")"

# A view and the details show their content from the first frame, also while the details close.
eval_text "window.verifyFlashes = new Set(); new MutationObserver(() => { if (document.querySelector('[aria-label=\"Loading history\"]')) window.verifyFlashes.add('history skeleton'); if (document.body.textContent.includes('This Routine was deleted')) window.verifyFlashes.add('deleted text'); }).observe(document.body, { childList: true, subtree: true, characterData: true })" >/dev/null
press "History"
wait_for "the history shows" --fn "location.search.includes('view=history') && !document.querySelector('[aria-label=\"Loading history\"]')"
press "Routines"
ab find role link click --name "$name" --exact >/dev/null
wait_for "the details show" --text "This Routine has no run yet."
ab press Escape >/dev/null
wait_for "the details are closed" --fn "!document.querySelector('[role=dialog]')"
expect_equal "flashes of other content" "" "$(eval_text "[...window.verifyFlashes].join(', ')")"

press "$name is active"
wait_for "the row of '$name' is paused" --fn "$(row_has Paused)"
expect_equal "state after Pause" "paused|1" "$(routine_value "state, next_run_at_ms is null")"

open_row_menu_item "Delete"
wait_for "the dialog tells what stays" --text "Its sessions and their worktrees"
press "Delete Routine"
wait_for "the row of '$name' is gone" --fn "!($(row_has Paused))"
expect_equal "rows after Delete" 0 "$(db_value "select count(*) from routines where name = $(sql_string "$name")")"
