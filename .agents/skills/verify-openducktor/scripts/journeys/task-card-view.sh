# Journey task-card-view: switch the Kanban task cards between Normal and Compact through the
# board toggle, the Settings dialog, and the command palette. Proves the card layout, the saved
# kanban.taskCardView in config.json, and the choice after a reload.
pick_seeded_workspace
HEADER_VIEW='main [role=radiogroup][aria-label="Task card view"]'
SETTINGS_VIEW='[role=dialog] [role=radiogroup][aria-labelledby="kanban-task-card-view-label"]'
# A normal card shows the short task ID. A compact card shows only its copy button.
JS_CARDS="[...document.querySelectorAll('article[data-kanban-task-id]')]"
JS_COMPACT_CARD="(card) => ![...card.querySelectorAll('span')].some((span) => span.textContent === card.dataset.kanbanTaskId.split('-').pop())"

# Prints <cards>|<compact cards>|<average card height in px> of the open board.
card_state() {
  eval_text "(() => { const cards = $JS_CARDS; const height = cards.reduce((sum, card) => sum + card.getBoundingClientRect().height, 0); return cards.length + '|' + cards.filter($JS_COMPACT_CARD).length + '|' + Math.round(height / Math.max(cards.length, 1)); })()" ||
    fail "Could not read the cards."
}
saved_view() { json_value "$CONFIG_DIR/config.json" 'd.kanban.taskCardView'; }
checked_view() {
  eval_text "document.querySelector($(js_string "$HEADER_VIEW [role=radio][aria-checked=true]"))?.getAttribute('aria-label') ?? ''" ||
    fail "Could not read the Task card view choice."
}
# The board shows its cards and the header choice <view>, and no save is pending.
wait_for_board() {
  wait_for "the board of '$W' shows its cards" --fn "$JS_CARDS.length > 0"
  wait_for "the Task card view choice shows '$1'" --fn "!!document.querySelector($(js_string "$HEADER_VIEW [role=radio][aria-label=$1][aria-checked=true]")) && !document.querySelector('[aria-busy=true]')"
}
# The session links of a card load after its task and make a normal card higher, so a height waits for
# them when the workspace has some.
wait_for_sessions() {
  [[ $(db_value "select count(*) from task_sessions s join workspaces w using (workspace_id)
    join tasks t on t.workspace_id = s.workspace_id and t.id = s.task_id
    where w.workspace_name = $(sql_string "$W") and t.status != 'closed'") != 0 ]] || return 0
  wait_for "the cards show their sessions" --fn "$JS_CARDS.some((card) => card.querySelector('button[aria-label^=\"Open \"][aria-label\$=\" session\"]'))"
}
# Clicks the radio <name> inside <group>. The header and the Settings dialog both have a radio
# Compact, so the wait looks inside <group> only.
choose_view() {
  local group=$1 name=$2
  wait_for "radio '$name' takes a click" --fn "(() => { const radio = document.querySelector($(js_string "$group [role=radio][aria-label=$name]")); return !!radio && radio.getAttribute('aria-disabled') !== 'true'; })()"
  wait_for "the page is still before '$name'" --fn "$JS_PAGE_STILL"
  dismiss_toasts
  ab find role radio click --name "$name" --exact >/dev/null || fail "Could not click the radio '$name'."
}

# 1. The board toggle. Start from Normal, so the journey can run again.
open_board "$W"
wait_for "the Task card view choice loads" --fn "!!document.querySelector($(js_string "$HEADER_VIEW [role=radio][aria-checked=true]"))"
if [[ $(checked_view) != Normal ]]; then
  choose_view "$HEADER_VIEW" Normal
fi
# The header shows the choice before the tasks load, so wait for the cards before the measure.
wait_for_board Normal
wait_for_sessions
IFS='|' read -r cards_before _ height_before <<<"$(card_state)"
info "normal cards: $cards_before, average height ${height_before}px"
ab screenshot "$E/50-board-normal-before.png" >/dev/null

choose_view "$HEADER_VIEW" Compact
wait_for_board Compact
IFS='|' read -r cards compact height <<<"$(card_state)"
ab snapshot -i >"$E/51-board-compact.txt"
ab screenshot "$E/51-board-compact.png" >/dev/null
saved_view >"$E/52-config-after-compact.txt"
expect_equal "compact cards after the board toggle chose Compact" "$cards" "$compact"
expect_true "average card height drops from ${height_before}px (now ${height}px)" test "$height" -lt "$((height_before * 9 / 10))"
expect_equal "saved kanban.taskCardView" compact "$(saved_view)"

open_board "$W"
wait_for "the Task card view choice loads after the reload" --fn "!!document.querySelector($(js_string "$HEADER_VIEW [role=radio][aria-checked=true]")) && $JS_CARDS.length > 0"
IFS='|' read -r cards compact _ <<<"$(card_state)"
ab screenshot "$E/53-board-after-reload.png" >/dev/null
expect_equal "Task card view choice after a reload" Compact "$(checked_view)"
expect_equal "compact cards after a reload" "$cards" "$compact"

choose_view "$HEADER_VIEW" Normal
wait_for_board Normal
wait_for_sessions
IFS='|' read -r cards compact height <<<"$(card_state)"
ab screenshot "$E/54-board-normal-after.png" >/dev/null
expect_equal "compact cards after the board toggle chose Normal" 0 "$compact"
expect_true "average card height comes back to ${height_before}px (now ${height}px)" test "$height" -ge "$((height_before * 98 / 100))" -a "$height" -le "$((height_before * 102 / 100))"
expect_equal "saved kanban.taskCardView" normal "$(saved_view)"

# 2. The Kanban section of Settings. Save settings also saves the selected repository, so save it
# only with verify-scratch selected. The setting is global, so the seeded board shows the result.
ensure_scratch_workspace
open_board "$WORKSPACE_NAME"
press "Settings"
wait_for "the repository settings show" --text "Tile letters"
press "Kanban"
wait_for "the Kanban settings show" --text "Choose the task-card density used on the Kanban board."
choose_view "$SETTINGS_VIEW" Compact
wait_for "the Settings choice shows Compact" --fn "!!document.querySelector($(js_string "$SETTINGS_VIEW [role=radio][aria-label=Compact][aria-checked=true]"))"
ab screenshot "$E/55-settings-compact.png" >/dev/null
expect_equal "saved kanban.taskCardView before Save settings" normal "$(saved_view)"
press "Save settings"
wait_for "the dialog closes" --fn "!document.querySelector('[role=dialog]')"
open_board "$W"
wait_for_board Compact
IFS='|' read -r cards compact _ <<<"$(card_state)"
ab screenshot "$E/56-board-after-settings.png" >/dev/null
expect_equal "compact cards after Settings saved Compact" "$cards" "$compact"
expect_equal "saved kanban.taskCardView" compact "$(saved_view)"

# 3. The command palette action, which leaves the board on Normal.
press "Search and run commands"
wait_for "the command palette opens" "[role=dialog] input"
ab keyboard type "Task cards: Normal" >/dev/null || fail "Could not type in the command palette."
wait_for "the action 'Task cards: Normal' is selected" --fn "($JS_NAME)(document.querySelector('[role=option][aria-selected=true]')?.innerText) === 'Task cards: Normal'"
ab press Enter >/dev/null
wait_for "the command palette closes" --fn "!document.querySelector('[role=dialog]')"
wait_for_board Normal
IFS='|' read -r cards compact _ <<<"$(card_state)"
ab screenshot "$E/57-board-after-palette.png" >/dev/null
expect_equal "compact cards after the palette chose Normal" 0 "$compact"
expect_equal "saved kanban.taskCardView" normal "$(saved_view)"
