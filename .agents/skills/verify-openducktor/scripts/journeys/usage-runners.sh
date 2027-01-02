# Journey usage-runners: connect a second runner with its own Claude Code history and read Usage. Proves
# that the overview has one row for each runtime, that Breakdown compares the runners, and that the runner
# filter reads that runner only.
history=$RUN_DIR/scratch/usage-history-$(date +%s)
mkdir -p "$history/claude/projects/-verify" "$history/codex" "$history/data"
# Two requests of one session, 1,000 tokens in total.
node -e '
  const line = (id) => JSON.stringify({ type: "assistant", sessionId: "verify-usage", timestamp: new Date().toISOString(), cwd: "/verify/usage-folder", requestId: id,
    message: { id, model: "claude-opus-5-5", usage: { input_tokens: 100, cache_read_input_tokens: 300, cache_creation_input_tokens: 50, output_tokens: 50 } } });
  console.log([line("r1"), line("r2")].join("\n"));
' >"$history/claude/projects/-verify/verify-usage.jsonl"

export CLAUDE_CONFIG_DIR=$history/claude CODEX_HOME=$history/codex XDG_DATA_HOME=$history/data
connect_runner
unset CLAUDE_CONFIG_DIR CODEX_HOME XDG_DATA_HOME

row_of() { eval_text "[...document.querySelectorAll('tbody tr')].map((row) => ($JS_NAME)(row.textContent)).find((text) => text.includes($(js_string "$1"))) ?? ''"; }
runtime_rows() { eval_text "String([...document.querySelectorAll('[aria-label=\"By runtime\"] li')].filter((row) => row.textContent.includes('Claude Code')).length)"; }
pick_runner() {
  ab eval "document.querySelector('button[aria-label=Runner]').click()" >/dev/null
  wait_for "the runner menu shows '$1'" --fn "[...document.querySelectorAll('[role=option]')].some((option) => option.textContent.includes($(js_string "$1")))"
  ab eval "[...document.querySelectorAll('[role=option]')].find((option) => option.textContent.includes($(js_string "$1"))).click()" >/dev/null
  wait_for "the page shows '$1'" --fn "document.querySelector('button[aria-label=Runner]').textContent.includes($(js_string "$1")) && !document.querySelector('[aria-busy=true]')"
}

open_app usage
wait_for "the report shows" --text "Processed tokens"
wait_for "no runner still reads" --fn "!document.querySelector('header p[role=status]')"
expect_equal "Claude Code rows in the overview of all runners" 1 "$(runtime_rows)"
# The page shows the ready runners first, so the option can go and come back while a runner reads.
wait_for "Breakdown selects the runners" --fn "(() => { const option = [...document.querySelectorAll('[role=radio]')].find((radio) => ($JS_NAME)(radio.textContent) === 'Runner'); option?.click(); return option?.getAttribute('aria-checked') === 'true'; })()"
wait_for "Breakdown shows the runner" --fn "[...document.querySelectorAll('tbody tr')].some((row) => row.textContent.includes($(js_string "$RUNNER_NAME")))"
expect_true "Breakdown shows the 1,000 tokens of the runner" grep -q "1.00K$" <<<"$(row_of "$RUNNER_NAME")"
ab screenshot "$E/01-all-runners.png" >/dev/null

pick_runner "$RUNNER_NAME"
wait_for "the total of the runner shows" --text "1 session"
ab find role radio click --name "Project" --exact >/dev/null
expect_true "The filtered report has the folder of the runner" grep -q "usage-folder" <<<"$(row_of usage-folder)"
ab screenshot "$E/02-one-runner.png" >/dev/null
pick_runner "All runners"

open_app kanban
press "Settings"
turn_off_remote_control
