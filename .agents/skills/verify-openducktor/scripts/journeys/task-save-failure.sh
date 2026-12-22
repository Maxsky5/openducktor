# Journey task-save-failure: make the host reject a Create task and a Save changes in
# verify-scratch, then use Reopen of the failure message and save again.
# Proves that a failed background save shows Reopen, that Reopen shows the form with its fields,
# its staged image, and the host error, and that the second save keeps the image.
ensure_scratch_workspace
W=$WORKSPACE_NAME
stamp=$(date +%s)
title="Verify failure $stamp"
# The host rejects a description that references an image without a staged image.
missing_image='![gone](odt-asset:00000000-0000-4000-8000-000000000000)'
host_error="00000000-0000-4000-8000-000000000000"

# An 8 by 8 PNG for the description image.
python3 - "$E/pixel.png" <<'PY' || fail "Could not write the test image."
import struct, sys, zlib
def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
rows = b"".join(b"\x00" + b"\xff\x80\x00" * 8 for _ in range(8))
with open(sys.argv[1], "wb") as image:
    image.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 8, 8, 8, 2, 0, 0, 0))
                + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))
PY

markdown_source() { ab eval "document.querySelector('[aria-label=\"Markdown source\"]').value" | python3 -c 'import json, sys; print(json.loads(sys.stdin.read()), end="")'; }
task_dialog_shows() { eval_text "[...document.querySelectorAll('[data-slot=\"dialog-content\"]')].some((c) => c.dataset.state === 'open' && c.querySelector('h2')?.textContent === $(js_string "$1"))"; }
footer_error() { eval_text "document.querySelector('[data-slot=\"dialog-content\"][data-state=\"open\"] [data-slot=\"dialog-footer\"] p')?.textContent ?? ''"; }
title_field() { eval_text "[...document.querySelectorAll('[data-slot=\"dialog-content\"][data-state=\"open\"] label')].find((l) => l.textContent.startsWith('Title'))?.control?.value ?? ''"; }
preview_count() { eval_text "String(document.querySelectorAll('[data-slot=\"dialog-content\"][data-state=\"open\"] img[src^=\"blob:\"]').length)"; }

# Saves with the missing image, then checks the failure message, Reopen, and the reopened form.
# $1 is the submit button, $2 the toast title, $3 the dialog title, $4 the expected title field.
fail_then_reopen() {
  local good
  press "Markdown"
  good=$(markdown_source) || fail "Could not read the Markdown source."
  fill_field "Markdown source" "$good
$missing_image"
  press "$1"
  wait_for "the failure message '$2' shows Reopen" --fn "[...document.querySelectorAll('[data-sonner-toast]')].some((t) => t.textContent.includes($(js_string "$2")) && [...t.querySelectorAll('button')].some((b) => b.textContent === 'Reopen'))"
  shot=$((shot + 1))
  ab screenshot "$E/$(printf '%02d' "$shot")-failure-${1// /-}.png" >/dev/null
  # The toast stack opens under the pointer and moves its buttons, so hover first, then click.
  wait_for "the page is still before pointing at Reopen" --fn "$JS_PAGE_STILL"
  ab find role button hover --name Reopen --exact >/dev/null || fail "Could not point at Reopen."
  wait_for "the page is still before Reopen" --fn "$JS_PAGE_STILL"
  ab find role button click --name Reopen --exact >/dev/null || fail "Could not click Reopen."
  wait_for "the $3 dialog opens again" --fn "[...document.querySelectorAll('[data-slot=\"dialog-content\"]')].some((c) => c.dataset.state === 'open' && c.querySelector('h2')?.textContent === $(js_string "$3"))"
  wait_for "the reopened form shows its staged image" --fn "document.querySelectorAll('[data-slot=\"dialog-content\"][data-state=\"open\"] img[src^=\"blob:\"]').length > 0"
  shot=$((shot + 1))
  ab screenshot "$E/$(printf '%02d' "$shot")-reopened-${1// /-}.png" >/dev/null
  expect_equal "the $3 dialog after Reopen" true "$(task_dialog_shows "$3")"
  expect_equal "the title field after Reopen" "$4" "$(title_field)"
  expect_true "the footer shows the host error after Reopen" grep -qF "$host_error" <<<"$(footer_error)"
  expect_equal "staged image previews after Reopen" 1 "$(preview_count)"
  press "Markdown"
  fill_field "Markdown source" "$good"
  press "$1"
  wait_for "the $3 dialog closes" --fn "![...document.querySelectorAll('[data-slot=\"dialog-content\"]')].some((c) => c.querySelector('h2')?.textContent === $(js_string "$3"))"
}

shot=0
open_board "$W"
press "New task in $W"
press "Task Standard implementation work item."
wait_for "the workflow or the details step shows" --fn "!!document.querySelector('[role=radiogroup][aria-label=Workflows], [contenteditable=true]')"
if [[ $(ab eval "!!document.querySelector('[role=radiogroup][aria-label=Workflows]')") == true ]]; then
  press "Continue"
fi
wait_for "the description editor shows" '[contenteditable="true"]'
fill_field "Title *" "$title"
ab upload '[aria-label="Task description images"]' "$E/pixel.png" >/dev/null || fail "Could not pick the test image."
wait_for "the image is staged" --fn "document.querySelectorAll('[data-slot=\"dialog-content\"] img[src^=\"blob:\"]').length > 0"
fail_then_reopen "Create task" "Could not create task" "Create task" "$title"
wait_for "the card of '$title' shows" --fn "[...document.querySelectorAll('article')].some((a) => a.textContent.includes($(js_string "$title")))"

id=$(db_value "select id from tasks where title = $(sql_string "$title")")
expect_equal "tasks titled '$title'" 1 "$(db_value "select count(*) from tasks where title = $(sql_string "$title")")"
expect_equal "images of $id" "1|pixel.png" "$(db_value "select count(*) || '|' || max(original_name) from task_assets where task_id = $(sql_string "$id")")"

press "Open details for $title"
press "Edit"
wait_for "the Edit task dialog shows" --fn "[...document.querySelectorAll('h2')].some((h) => h.textContent === 'Edit task')"
fill_field "Title *" "$title edited"
ab upload '[aria-label="Task description images"]' "$E/pixel.png" >/dev/null || fail "Could not pick the second test image."
wait_for "the second image is staged" --fn "document.querySelectorAll('[data-slot=\"dialog-content\"] img[src^=\"blob:\"]').length > 0"
fail_then_reopen "Save changes" "Could not update task" "Edit task" "$title edited"
wait_for "the saved title shows" --fn "[...document.querySelectorAll('article')].some((a) => a.textContent.includes($(js_string "$title edited")))"
shot=$((shot + 1))
ab screenshot "$E/$(printf '%02d' "$shot")-board-after.png" >/dev/null

expect_equal "title of $id" "$title edited" "$(db_value "select title from tasks where id = $(sql_string "$id")")"
expect_equal "images of $id after the edit" 2 "$(db_value "select count(*) from task_assets where task_id = $(sql_string "$id")")"
