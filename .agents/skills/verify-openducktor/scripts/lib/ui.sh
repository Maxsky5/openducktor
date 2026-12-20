# Browser steps of odt-verify. odt-verify sources this file. Bash 3.2 compatible (macOS /bin/bash).
# Every wait names its step, so a timeout tells which step failed.

# JavaScript conditions for `agent-browser wait --fn`. Looping animations, such as the product scenes
# of the welcome tour, never end, so only finite animations count.
JS_STILL="(element) => element.getAnimations({ subtree: true }).every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)"
JS_TOP_DIALOG="() => [...document.querySelectorAll('[role=dialog]')].pop()"
# A click lands where it should when no view transition runs and the top dialog, if any, is still.
JS_PAGE_STILL="(() => { const d = ($JS_TOP_DIALOG)(); return !document.activeViewTransition && (!d || ($JS_STILL)(d)); })()"
# A screenshot shows the end state when no finite animation runs on the page, such as the fade-in of
# a transcript.
JS_ALL_STILL="(!document.activeViewTransition && ($JS_STILL)(document.body))"
# Names as the accessibility tree builds them: the aria-label, else the text outside aria-hidden
# elements. A shortcut hint such as ⌃⇧O is aria-hidden, so it is not part of the name.
JS_NAME="(text) => (text || '').replace(/\\s+/g, ' ').trim()"
JS_TEXT="(element) => { const parts = []; const walk = (node) => { for (const child of node.childNodes) { if (child.nodeType === Node.TEXT_NODE) parts.push(child.textContent); else if (child.nodeType === Node.ELEMENT_NODE && child.getAttribute('aria-hidden') !== 'true') walk(child); } }; walk(element); return parts.join(' '); }"
JS_ENABLED_BUTTON="(name) => [...document.querySelectorAll('button')].find((b) => !b.disabled && ($JS_NAME)(b.getAttribute('aria-label') || ($JS_TEXT)(b)) === name)"
JS_FIELD="(label) => [...document.querySelectorAll('input, textarea')].find((e) => ($JS_NAME)(e.getAttribute('aria-label') || e.labels?.[0]?.innerText) === label)"
# A dialog field takes text only when its dialog is the top dialog, holds the focus, and shows no
# loading skeleton (.animate-pulse). Before that, a fill fails with not_editable.
JS_FIELD_READY="(label) => { const field = ($JS_FIELD)(label); const d = field?.closest('[role=dialog]'); return !!field && (!d || (d === ($JS_TOP_DIALOG)() && d.contains(document.activeElement) && !d.querySelector('.animate-pulse'))); }"

# Quotes a value as a JavaScript string.
js_string() {
  local value=${1//\\/\\\\}
  value=${value//\'/\\\'}
  printf "'%s'" "$value"
}

ab() { agent-browser --headed false --session "$BROWSER_SESSION" "$@"; }

# Prints the string result of a JavaScript expression without the JSON quotes of `ab eval`.
eval_text() {
  local value
  value=$(ab eval "$1") || return 1
  value=${value#\"}
  printf '%s\n' "${value%\"}"
}

# On a timeout inside a journey, it saves the page as evidence/<journey>/failed-step.png.
wait_for() {
  local step=$1 url
  shift
  ab wait "$@" >/dev/null && return 0
  if [[ -n ${E:-} ]]; then
    url=$(ab get url 2>/dev/null || true)
    ab screenshot "$E/failed-step.png" >/dev/null 2>&1 || true
    ab snapshot -i >"$E/failed-step.txt" 2>/dev/null || true
    fail "Timed out at step: $step. The page $url is in $E/failed-step.png and failed-step.txt."
  fi
  fail "Timed out at step: $step. Look at the page: odt-verify browser $RUN screenshot <file>"
}

open_app() {
  ab set viewport 1440 900 >/dev/null || fail "Could not set the browser viewport."
  ab open "$FRONTEND_URL/$1" >/dev/null || fail "Could not open $FRONTEND_URL/$1."
  wait_for "the startup splash leaves" "#openducktor-startup" --state detached
}

# Toasts show at the bottom right, above dialogs, and can cover a dialog button. Some never close by
# themselves. This prints each toast, then clicks its close button, as a user does.
dismiss_toasts() {
  local titles
  titles=$(eval_text "[...document.querySelectorAll('[data-sonner-toast]')].map((t) => t.querySelector('[data-title]')?.textContent.trim() || t.textContent.trim()).join(' | ')") ||
    fail "Could not read the toasts."
  [[ -n $titles ]] || return 0
  info "dismissed toasts: $titles"
  ab eval "document.querySelectorAll('[data-sonner-toast] [data-close-button]').forEach((b) => b.click())" >/dev/null ||
    fail "Could not close the toasts."
  wait_for "the toasts close" --fn "!document.querySelector('[data-sonner-toast]')"
}

# Clicks an enabled button element by its accessible name when the page is still and no toast covers
# it. A button element can have another role, such as radio, tab, or switch; the click uses that role.
press() {
  local role
  wait_for "button '$1' is enabled" --fn "!!($JS_ENABLED_BUTTON)($(js_string "$1"))"
  wait_for "the page is still before '$1'" --fn "$JS_PAGE_STILL"
  dismiss_toasts
  role=$(eval_text "($JS_ENABLED_BUTTON)($(js_string "$1"))?.getAttribute('role') || 'button'") || fail "Could not read the role of '$1'."
  ab find role "$role" click --name "$1" --exact >/dev/null || fail "Could not click the $role '$1'."
}

# Fills a text field by its label when it takes text and the page is still.
fill_field() {
  wait_for "field '$1' takes text" --fn "($JS_FIELD_READY)($(js_string "$1"))"
  wait_for "the page is still before '$1'" --fn "$JS_PAGE_STILL"
  ab find label "$1" fill "$2" >/dev/null || fail "Could not fill the field '$1'."
}

# The folder steps of onboarding and of the Open repository dialog: opens <folder> as workspace
# <name>. Only the button that accepts the folder differs. The workspace step fills in the folder
# name after it renders, so the name waits for it; a fill before that merges both names.
open_repository_folder() {
  local folder=$1 accept_button=$2 name=$3
  fill_field "Open path" "$folder"
  press "Load path"
  press "$accept_button"
  press "Skip Git provider setup"
  wait_for "the workspace name gets its default" --fn "!!($JS_FIELD)('Workspace name')?.value"
  fill_field "Workspace name" "$name"
  press "Continue to models"
  press "Open repository"
}
