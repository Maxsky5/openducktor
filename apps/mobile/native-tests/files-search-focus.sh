#!/usr/bin/env bash
set -euo pipefail

session=${1:?Pass the agent-device session for an iPhone with Files open.}
device() { agent-device "$@" --session "$session"; }

field=$(device snapshot -i | awk '/\[text-field\] "Search / {print $1; exit}')
[[ -n "$field" ]] || { echo 'Open a loaded Files folder with an empty search.' >&2; exit 1; }
device press "$field"
device type odt-files-search-focus-probe
device wait text 'No Results' 10000

clear_search() {
  local clear
  clear=$(device snapshot -i | awk '/\[button\] "Clear / {ref=$1} END {print ref}')
  [[ -n "$clear" ]] || { echo 'Search must show an accessible clear button.' >&2; exit 1; }
  device press "$clear"
}

clear_search
# Let the system keyboard finish its dismissal animation if the tap took focus away.
device wait 500
device type odt-files-search-second-probe || {
  echo 'Clear must keep focus in the search field.' >&2
  exit 1
}
device snapshot -i | awk '/\[text-field\] "odt-files-search-second-probe"/ {typed=1} END {exit !typed}'
clear_search
