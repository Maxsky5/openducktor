# Journey remote-browser: open a loopback page on a second runner and click its live picture.
# The page reports its own size in the tab title, independent of the client display scale.
open_linked_draft
choose_draft_runner
node "$WEB_DIR/dist/cli.js" browser setup --config-dir "$RUNNER_HOME" >"$E/setup.log" 2>&1 ||
  fail "Chrome for Testing setup failed. Read $E/setup.log."

node >"$E/port" <<'JS' &
const page = `<!doctype html><title>Runner probe</title>
  <style>body {display: grid; place-items: center; height: 100vh; margin: 0} button {padding: 20px}</style>
  <button onclick="document.body.style.background = 'lime'; document.title = this.textContent = innerWidth + ' by ' + innerHeight">Report size</button>`;
const server = require("node:http").createServer((request, response) => {
  response.writeHead(200, {"Content-Type": "text/html"});
  response.end(page);
});
server.listen(0, "127.0.0.1", () => console.log(server.address().port));
JS
page_pid=$!
trap 'kill "$page_pid" 2>/dev/null || true; wait "$page_pid" 2>/dev/null || true; remove_runner' EXIT

press "Show right panel"
wait_for "the right panel opens" '[aria-label="Close Diffs"]'
wait_for "the right panel stops moving" --fn "$JS_ALL_STILL"
press "New tab in the right panel"
wait_for "the tab picker opens" '[aria-label="Open a tab"]'
ab find role button click --name Browser --exact >/dev/null || fail "Could not open the Browser card."
wait_for "the browser toolbar takes input" --fn "!!document.querySelector('[aria-label=Address]:not([inert] *)')"
press "Page size"
press "Mobile 390 × 844"
[[ -s $E/port ]] || fail "The loopback server did not start."
fill_field "Address" "http://127.0.0.1:$(cat "$E/port")"
ab press Enter >/dev/null || fail "Could not open the loopback address."
wait_for "the runner opens the page" --text "Runner probe"
# Check a corner of the JPEG away from the button. Allow for compression.
pixel="(() => {
  const page = document.querySelector('canvas[aria-label=\"Live page\"]');
  if (!page) return;
  const sample = document.createElement('canvas').getContext('2d');
  sample.drawImage(page, 5, 5, 1, 1, 0, 0, 1, 1);
  return sample.getImageData(0, 0, 1, 1).data;
})()"
wait_for "the white page arrives" --fn "($pixel)?.[0] > 240"
ab screenshot "$E/page.png" >/dev/null
ab click 'canvas[aria-label="Live page"]' >/dev/null || fail "Could not click the live page."
wait_for "the click reports the mobile viewport in the tab title" --text "390 by 844"
wait_for "the green page arrives after the click" --fn "(([r, g]) => r < 20 && g > 240)($pixel)"
check_passed "the runner received the click at the selected page size"
ab screenshot "$E/clicked.png" >/dev/null

stop_runner
wait_for "the live tab reports the disconnect" --text "Runner offline. Start $RUNNER_NAME to continue."
ab screenshot "$E/offline.png" >/dev/null
check_passed "the browser shows Runner offline"
press "Discard"
wait_for "the draft page closes" --fn "!location.search.includes('draft=')"
press "Settings"
turn_off_remote_control
