# Journey kanban-label-filter: filter the Kanban board of a seeded workspace by one label with the
# Labels menu, then clear the filter in the menu and with Clear. Proves that the board shows only
# the cards of the tasks with that label, and all of its cards again after each clear.
LABELS_LIST='[role=listbox][aria-label=Labels]'
JS_CARD_IDS="[...document.querySelectorAll('article[data-kanban-task-id]')].map((card) => card.dataset.kanbanTaskId).join(' ')"

# The seeded workspace with the most open tasks that have a label, unless W names one.
if [[ -z ${W:-} ]]; then
  W=$(db_value "select w.workspace_name from task_labels l
    join tasks t on t.workspace_id = l.workspace_id and t.id = l.task_id
    join workspaces w on w.workspace_id = t.workspace_id
    where w.closed = 0 and t.status != 'closed' and w.workspace_name != $(sql_string "$WORKSPACE_NAME")
    group by w.workspace_id order by count(distinct t.id) desc limit 1")
  [[ -n $W ]] || fail "No seeded workspace has an open task with a label. Add a label to a task in the development app, or set W."
  info "workspace: $W (set W to choose another)"
fi

# Prints the task IDs of the cards on the board, sorted, on one line.
card_ids() {
  local ids
  ids=$(eval_text "$JS_CARD_IDS") || fail "Could not read the cards."
  printf '%s\n' $ids | LC_ALL=C sort | paste -sd ' ' -
}
# Prints <ids> as an SQL list.
sql_list() {
  local id list=''
  for id in $1; do list="$list${list:+, }$(sql_string "$id")"; done
  printf '%s' "$list"
}
checked_labels() {
  eval_text "[...document.querySelectorAll($(js_string "$LABELS_LIST [role=option][aria-checked=true]"))].map((o) => ($JS_NAME)(o.innerText)).join(' ')" ||
    fail "Could not read the checked labels."
}
# Clicks the option <label> of the open Labels menu, which keeps the menu open.
toggle_label() {
  wait_for "option '$1' of the Labels menu shows" --fn "[...document.querySelectorAll($(js_string "$LABELS_LIST [role=option]"))].some((o) => ($JS_NAME)(o.innerText) === $(js_string "$1"))"
  wait_for "the page is still before option '$1'" --fn "$JS_PAGE_STILL"
  ab find role option click --name "$1" --exact >/dev/null || fail "Could not click the option '$1'."
}
# Prints each task of <ids> with its labels, such as `fairnest-39vc(auth,tech-debt)`.
cards_with_labels() {
  [[ -n $1 ]] || { printf 'none'; return 0; }
  db_value "select t.id || '(' || coalesce((select group_concat(l.label, ',') from task_labels l
      where l.workspace_id = t.workspace_id and l.task_id = t.id), 'no label') || ')'
    from tasks t join workspaces w using (workspace_id)
    where w.workspace_name = $(sql_string "$W") and t.id in ($(sql_list "$1"))" | paste -sd ' ' -
}
# expect_equal on the card IDs. When they differ, also prints the extra and the missing cards.
expect_cards() {
  local actual extra missing
  actual=$(card_ids)
  expect_equal "$1" "$2" "$actual"
  [[ $actual != "$2" ]] || return 0
  extra=$(LC_ALL=C comm -13 <(printf '%s\n' $2) <(printf '%s\n' $actual) | paste -sd ' ' -)
  missing=$(LC_ALL=C comm -23 <(printf '%s\n' $2) <(printf '%s\n' $actual) | paste -sd ' ' -)
  info "extra cards: $(cards_with_labels "$extra"). Missing cards: $(cards_with_labels "$missing")."
}
close_menu() {
  ab press Escape >/dev/null || fail "Could not press Escape."
  wait_for "the Labels menu closes" --fn "!document.querySelector('[role=dialog]')"
}

open_board "$W"
wait_for "the board of '$W' shows its cards" --fn "document.querySelectorAll('article[data-kanban-task-id]').length > 0"
# A lane with 30 or more cards renders only the cards near the view, so the card IDs would miss some.
rendered=$(eval_text "(() => { let shown = 0, total = 0; for (const lane of document.querySelectorAll('section[data-kanban-lane-id]')) { shown += lane.querySelectorAll('article[data-kanban-task-id]').length; const badge = [...lane.querySelectorAll('header *')].find((e) => /^\\d+ tasks?$/.test(e.textContent.trim())); total += Number(badge?.textContent.trim().split(' ')[0] ?? 0); } return shown + ' of ' + total; })()") ||
  fail "Could not count the cards."
[[ ${rendered% of *} == "${rendered#* of }" ]] ||
  fail "The board of '$W' renders $rendered cards: a lane with 30 or more cards renders only the cards near the view. Set W to another workspace."
before=$(card_ids)
cards=$(printf '%s\n' $before | wc -l | tr -d ' ')
# The label that the most cards have, but not every card, so the filter must hide some cards. The
# labels that other journeys add (verify, mcp) grow with each try, so they do not count: each try of
# a run then tests the same label.
labels_of_cards="from task_labels l join workspaces w using (workspace_id)
  where w.workspace_name = $(sql_string "$W") and l.task_id in ($(sql_list "$before"))"
label=$(db_value "select l.label $labels_of_cards and l.label not in ('verify', 'mcp') group by l.label having count(*) < $cards order by count(*) desc, l.label limit 1")
[[ -n $label ]] || fail "No label of '$W' is on some but not all of its $cards cards. Set W to another workspace."
expected=$(db_value "select l.task_id $labels_of_cards and l.label = $(sql_string "$label")" | LC_ALL=C sort | paste -sd ' ' -)
info "label '$label': $(printf '%s\n' $expected | wc -l | tr -d ' ') of $cards cards"
printf 'label: %s\nall cards: %s\ncards with the label: %s\n' "$label" "$before" "$expected" >"$E/01-cards.txt"
ab screenshot "$E/01-board-before.png" >/dev/null

# 1. Pick the label in the menu.
press "Labels"
toggle_label "$label"
wait_for "the Labels button shows '$label'" --fn "!!($JS_ENABLED_BUTTON)($(js_string "Labels: $label"))"
ab screenshot "$E/02-labels-menu.png" >/dev/null
expect_equal "checked options of the Labels menu" "$label" "$(checked_labels)"
expect_cards "cards with the label '$label' selected" "$expected"
close_menu
ab snapshot -i >"$E/03-board-filtered.txt"
ab screenshot "$E/03-board-filtered.png" >/dev/null

# 2. Clear the label in the menu.
press "Labels: $label"
toggle_label "$label"
wait_for "the Labels button shows no selection" --fn "!!($JS_ENABLED_BUTTON)('Labels')"
expect_equal "checked options of the Labels menu after the second click" "" "$(checked_labels)"
expect_cards "cards after the menu cleared the label" "$before"
close_menu
ab screenshot "$E/04-board-after-menu-clear.png" >/dev/null

# 3. Pick the label again, and clear it with the Clear button.
press "Labels"
toggle_label "$label"
wait_for "the Labels button shows '$label' again" --fn "!!($JS_ENABLED_BUTTON)($(js_string "Labels: $label"))"
close_menu
expect_cards "cards with the label '$label' selected again" "$expected"
press "Clear"
wait_for "the Clear button hides" --fn "!($JS_ENABLED_BUTTON)('Clear') && !!($JS_ENABLED_BUTTON)('Labels')"
ab screenshot "$E/05-board-after-clear.png" >/dev/null
expect_cards "cards after Clear" "$before"
