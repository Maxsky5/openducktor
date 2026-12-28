#!/usr/bin/env bash
set -euo pipefail

session=${1:?Pass the agent-device session for an iPhone with Workspaces open.}
runner=${2:?Pass the name of the runner with the untrusted checkout.}
device() { agent-device "$@" --session "$session"; }

device press "label=\"$runner · Online\" role=button"
device wait text 'Do you trust this repository?' 10000 || {
  echo 'The trust prompt must open above the Workspaces sheet.' >&2
  exit 1
}
