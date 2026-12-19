# Journey settings: change the tile letters of verify-scratch in the Settings dialog.
# Proves the saved row and the rail tile. Settings change only verify-scratch.
ensure_scratch_workspace
letters=VX
[[ $(db_value "select abbreviation from workspaces where workspace_id = $(sql_string "$WORKSPACE_NAME")") != VX ]] || letters=VY

open_board "$WORKSPACE_NAME"
press "Settings"
wait_for "the repository settings show" --text "Repository folder"
ab screenshot "$E/40-settings-before.png" >/dev/null
fill_field "Tile letters" "$letters"
press "Save settings"
wait_for "the dialog closes" --fn "!document.querySelector('[role=dialog]')"
ab screenshot "$E/41-sidebar-after.png" >/dev/null
db_value "select workspace_id, abbreviation from workspaces" >"$E/42-workspace-rows.txt"

expect_equal "saved tile letters" "$letters" "$(db_value "select abbreviation from workspaces where workspace_id = $(sql_string "$WORKSPACE_NAME")")"
expect_equal "letters on the rail tile" "\"$letters\"" "$(ab eval "document.querySelector('button[aria-label=$WORKSPACE_NAME]')?.innerText.trim()")"
