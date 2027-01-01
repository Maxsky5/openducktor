# Usage

Usage shows the tokens and the estimated cost of each agent runtime, from the native history of each runner. [The Usage document](../../../../docs/usage.md) gives its rules.

## Sub-features

- The overview, the trend chart, and the period table have one series for each runtime, summed over the runners.
- The runner menu beside the title limits the report to one runner. It shows with two or more registered runners.
- `Breakdown` ranks models, projects, and runners. A workspace is one project on all runners, and a folder names its runner.
- `Sources` gives the coverage of each runner.

## How to get to it (user POV)

1. Click the chart icon `Usage` at the bottom of the sidebar.

## Driving it with odt-verify

- `$V journey <run> usage-runners` (`scripts/journeys/usage-runners.sh`) connects a runner with its own Claude Code history of 1,000 tokens. It checks that the overview has one `Claude Code` row, that `Breakdown` shows the tokens of the runner, and that the runner menu limits the report to its folder.

## Gotchas

- The seeded run reads the real history of this computer. The seed has an index, so a first report takes some seconds. Delete `usage-index.sqlite` from the config dir of a stopped run to see a first read.
- A second runner on the same computer shares the real history folders, and the server counts a shared history once. Give the runner its own folders with `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and `XDG_DATA_HOME`, as the journey does.
- `Processed tokens` also shows while a slow runner still reads. No runner still reads when the header has no `p[role=status]` line. An alert above the report names the runners that it misses.
- `[aria-busy=true]` marks a report that still loads another selection.
