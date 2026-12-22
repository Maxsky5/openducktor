# Journey task-dialog-close: create a task, save it through Edit task, and close a New task form,
# three times each in verify-scratch, while a sampler reads the dialog every few milliseconds.
# Proves that Create task and Save changes close the dialog without a wait for the host, and that
# no closing dialog shows a footer error or another title or description.
ensure_scratch_workspace
W=$WORKSPACE_NAME
stamp=$(date +%s)

# Records the state, title, description, and footer error of the task dialog, and the time of the
# first click on a footer button.
JS_START_SAMPLER="(() => {
  clearInterval(window.__odtSampler);
  window.__odtSamples = [];
  window.__odtClick = null;
  document.addEventListener('click', (event) => {
    if (window.__odtClick === null && event.target.closest('[data-slot=\"dialog-footer\"] button'))
      window.__odtClick = performance.now();
  }, { capture: true });
  window.__odtSampler = setInterval(() => {
    const content = [...document.querySelectorAll('[data-slot=\"dialog-content\"]')]
      .find((node) => /^(Create|Edit) task$/.test(node.querySelector('h2')?.textContent ?? ''));
    window.__odtSamples.push(content ? {
      t: performance.now(),
      state: content.dataset.state,
      title: content.querySelector('h2')?.textContent,
      description: document.getElementById(content.getAttribute('aria-describedby'))?.textContent ?? null,
      error: content.querySelector('[data-slot=\"dialog-footer\"] p')?.textContent ?? null,
    } : { t: performance.now(), state: 'removed' });
  }, 4);
  return true;
})()"
# Stops the sampler and prints one line: click to closed ms|closed samples|titles|descriptions|errors.
JS_SAMPLER_RESULT="(() => {
  clearInterval(window.__odtSampler);
  const samples = window.__odtSamples;
  const shown = samples.filter((sample) => sample.state !== 'removed');
  const closed = shown.filter((sample) => sample.state === 'closed');
  const unique = (key) => [...new Set(shown.map((sample) => sample[key]))].join(' / ');
  const errors = [...new Set(shown.map((sample) => sample.error).filter(Boolean))].join(' / ') || 'none';
  const closedAt = closed[0]?.t;
  const delay = closedAt === undefined || window.__odtClick === null ? 'never' : Math.round(closedAt - window.__odtClick);
  return [delay, closed.length, unique('title'), unique('description'), errors].join('|');
})()"

# Runs one flow and checks its samples. $1 is the flow, $2 the title, $3 the description.
check_samples() {
  local flow=$1 title=$2 description=$3 result delay closed titles descriptions errors
  wait_for "the $flow dialog closes" --fn "window.__odtSamples.at(-1)?.state === 'removed'"
  eval_text "JSON.stringify(window.__odtSamples.filter((s) => s.t >= window.__odtClick - 10 && s.state !== 'removed').map((s) => [Math.round(s.t - window.__odtClick), s.state, s.title, s.description, s.error]))" \
    >"$E/timeline-${flow// /-}.json" || fail "Could not save the timeline of $flow."
  result=$(eval_text "$JS_SAMPLER_RESULT") || fail "Could not read the samples of $flow."
  printf '%s\n' "$result" >>"$E/samples.txt"
  IFS='|' read -r delay closed titles descriptions errors <<<"$result"
  info "$flow: closed ${delay} ms after the click, ${closed} closing samples"
  expect_true "the $flow dialog closes within 100 ms of the click" test "$delay" != never -a "$delay" -lt 100
  expect_true "the $flow dialog is sampled while it closes" test "$closed" -gt 0
  expect_equal "titles of the $flow dialog" "$title" "$titles"
  expect_equal "descriptions of the $flow dialog" "$description" "$descriptions"
  expect_equal "footer errors of the $flow dialog" "none" "$errors"
}

open_new_task_details() {
  press "New task in $W"
  press "Task Standard implementation work item."
  wait_for "the workflow or the details step shows" --fn "!!document.querySelector('[role=radiogroup][aria-label=Workflows], [contenteditable=true]')"
  if [[ $(ab eval "!!document.querySelector('[role=radiogroup][aria-label=Workflows]')") == true ]]; then
    press "Continue"
  fi
  wait_for "the description editor shows" '[contenteditable="true"]'
}

open_board "$W"
: >"$E/samples.txt"
for run in 1 2 3; do
  title="Verify close $stamp $run"
  open_new_task_details
  fill_field "Title *" "$title"
  ab eval "$JS_START_SAMPLER" >/dev/null || fail "Could not start the sampler."
  press "Create task"
  check_samples "create $run" "Create task" "Create a task in $W."
  wait_for "the card of '$title' shows" --fn "[...document.querySelectorAll('article')].some((a) => a.textContent.includes($(js_string "$title")))"
  expect_equal "tasks titled '$title'" 1 "$(db_value "select count(*) from tasks where title = $(sql_string "$title")")"

  id=$(db_value "select id from tasks where title = $(sql_string "$title")")
  press "Open details for $title"
  press "Edit"
  wait_for "the Edit task dialog shows" --fn "[...document.querySelectorAll('h2')].some((h) => h.textContent === 'Edit task')"
  fill_field "Title *" "$title edited"
  ab eval "$JS_START_SAMPLER" >/dev/null || fail "Could not start the sampler."
  press "Save changes"
  check_samples "edit $run" "Edit task" "Edit the details and documents of $id."
  wait_for "the saved title shows" --fn "[...document.querySelectorAll('article')].some((a) => a.textContent.includes($(js_string "$title edited")))"
  expect_equal "title of $id" "$title edited" "$(db_value "select title from tasks where id = $(sql_string "$id")")"
  ab press Escape >/dev/null
  wait_for "the details sheet closes" --fn "!document.querySelector('[role=dialog]')"

  open_new_task_details
  fill_field "Title *" "Verify discarded $stamp $run"
  ab eval "$JS_START_SAMPLER" >/dev/null || fail "Could not start the sampler."
  # The dialog has two Close buttons. The footer one comes first in the footer.
  wait_for "the page is still before Close" --fn "$JS_PAGE_STILL"
  ab click '[data-slot="dialog-footer"] button' >/dev/null || fail "Could not click the footer Close button."
  check_samples "close $run" "Create task" "Create a task in $W."
done
ab screenshot "$E/01-board-after.png" >/dev/null
expect_equal "discarded tasks" 0 "$(db_value "select count(*) from tasks where title like $(sql_string "Verify discarded $stamp %")")"
