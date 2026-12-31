---
name: verify-openducktor
description: Launch an OpenDucktor web runner from this checkout with a copy of the real development data (several workspaces, tasks, and sessions), and drive it like a user, headless with agent-browser, its SQLite databases, and the dev MCP server, to prove a change in the real app. Use to verify, demo, or screenshot a frontend, host, or MCP change.
---

# Verify OpenDucktor

A verification run is one web runner (`bun run dev` of `packages/openducktor-web`) with its own config dir. The config dir starts as a copy of the user's development data, so the app shows the workspaces, tasks, and sessions of real use, with their transcripts. Launch requires at least 2 usable workspaces, 1 open task, and 1 workspace session (see [Seed data](#seed-data)). You drive it like a user and keep the evidence on disk.

The web runner serves the same `packages/frontend` UI and `packages/host` host as the Electron app. Use it for every UI, host, and MCP feature. Only Electron shell behavior (preload, shell IPC, native menus, window chrome) needs the [Electron](#electron) path.

Run all commands from the repository root. The helper prints its usage with `help`:

```sh
V=.agents/skills/verify-openducktor/scripts/odt-verify
$V help
```

## Rules

- Start a host only with `$V launch`. The installed app gives its agent shells `OPENDUCKTOR_CONFIG_DIR=~/.openducktor`, and development refuses that production dir, so a bare `bun run browser:dev` stops at startup. The helper gives each run its own config dir and checks with `lsof` that the host opened it.
- Run one web runner per checkout. `bun run dev` rebuilds `packages/openducktor-web/dist`, and a live runner of the same checkout loads files from it. `launch` refuses when such a runner is live. Ask the user about a runner that you did not start.
- Drive the browser only with `$V browser <run>`. It uses the headless agent-browser session `odt-verify-<checkout id>-<run>`, so runs in other checkouts with the same name stay apart. The other sessions belong to other agents.
- Read the text of each confirm dialog before you confirm it. The close, archive, delete, and reset dialogs can remove worktrees and branches.
- Agent runtimes are real. Claude, Codex, and OpenCode use the user's own authentication and bill real usage. Start an agent session only when the change needs one, and tell the user.
- The seeded workspaces point at the user's real repositories, worktrees, runtime threads, and running processes. Views are safe there, and so is a new row in the data copy, such as a new task. One view has a side effect: opening a seeded session attaches its runtime thread to the run. While the run lives, another app or verify run that resumes that thread can fail, for example Codex with "already has an active writer". Open only sessions that the user is not working in, and stop the run when you are done. The session journeys, also in `journey all`, follow this rule: they open only sessions that were idle for an hour, and no Codex session. Do these actions only in the workspace `verify-scratch` (`$V add-scratch <run>`), or ask the user first:
  - Send a message to a session, resume a stopped turn or a paused message queue (`Resume`, `Resume queue`), or start a session.
  - Create or remove a worktree. Close, archive, delete, or reset a task. These remove the real worktrees and branches of a seeded task.
  - Merge, push, or open a pull request.
  - Change a task status. Autopilot can then start an agent.
  - Save the Settings dialog. `Save settings` also saves the selected repository, and some repository settings write files into it. Run a repository script.
  - Stop a process in `Processes`.

## Launch

Preconditions: `bun install` is done, and `bun`, `node` 24.14 or later, `cargo`, `git`, `sqlite3`, `lsof`, `curl`, and `agent-browser` are on `PATH`.

1. Pick a run name of lowercase letters, digits, and hyphens, for example `tasks-create-1`.
2. Run `$V launch <run>`. It creates `build/verify-openducktor/<run>/`, commits one file to `scratch/repo`, copies the development data (see [Seed data](#seed-data)), starts `bun run dev` in its own process group, and waits for the `Instance: browser-...` ready line. Run it with a tool timeout of 600 seconds. The first launch of a checkout builds the CLI and the Rust module of `packages/process-native`: about 30 seconds, or some minutes on a cold Cargo cache. Later launches take about 5 seconds.
3. Launch is done when it prints the host checks of [Doctor](#doctor) as `OK` lines, then `OK   run '<run>' is ready` and the `FRONTEND_URL`, `BACKEND_URL`, `INSTANCE_ID`, `HOST_PID`, `CONFIG_DIR`, `SCRATCH_REPO`, and `EVIDENCE_DIR` lines. The first launch of a run also prints `INFO seeded from ...` with the counts.
4. When the journey changes Git or a process, run `$V add-scratch <run>`. It opens the scratch repository as workspace `verify-scratch` through the `Open repository` dialog and selects it. It is done when it prints `OK   workspace 'verify-scratch' is open`.

To prove onboarding, launch with `$V launch <run> --empty` instead, and run `$V journey <run> onboarding`. `$V onboard <run>` drives the same steps without the checks. See [features/onboarding.md](features/onboarding.md).

When launch fails, it stops what it started and prints `FAIL` with the cause. Read `evidence/launcher.log`. When a tool timeout kills launch, run `$V cleanup <run>`: launch saves the launcher pid before it waits, so cleanup stops it. When `onboard` or `add-scratch` fails, its `FAIL` line names the step. Then run `$V cleanup <run>` and launch a new run, because onboarding keeps its saved step.

To load host, CLI, or MCP edits, run `$V stop <run>` and then `$V launch <run>`. The second launch keeps the data of the run and does not copy the seed again. Vite reloads frontend edits without a restart.

### Seed data

The first launch of a run copies `$ODT_VERIFY_SEED_DIR`, by default `~/.openducktor-dev`, the config dir of `bun run electron:dev` and `bun run browser:dev`. It refuses the production dir `~/.openducktor`.

- It copies `database.sqlite`, `runner.sqlite`, and `usage-index.sqlite` with SQLite backups through read-only connections, and copies `config.json`, `task-assets`, and `session-html-previews`. It leaves out `worktrees`, `credentials`, `remote-access`, `browser`, `logs`, and backups.
- The copy keeps the repository, worktree, and session paths, because a transcript loads only from its saved working directory. A workspace with no worktree folder gets `<seed dir>/worktrees/<workspace>`, the folder of the development app, because the host opens a task session only inside it. In the copy, launch turns off remote control, worktree removal when a task closes, the automatic archive of sessions whose pull request merged, and the resume of sessions after a usage limit. It also clears the trust in the shared files of each repository.
- Launch fails when the seed has fewer than 2 open workspaces with a repository on disk, 1 open task, or 1 workspace session. Then ask the user to add them in the development app, or to give another development config dir.
- `evidence/seed-summary.txt` records the source and the counts.
- Like the development app, the run fetches the remotes of the real repositories (`git fetch --prune`) for the Git panel and merge detection. That changes only remote-tracking branches.
- A development host of the seed dir can run at the same time: launch then copies the live databases, and both hosts work side by side. The copy does not change the seed dir. Tasks and sessions created later in the seed dir show only in the next run.

## Doctor

Run `$V doctor <run>` first when anything looks wrong. It only reads. Exit code 0 means the run is worth driving. Each line starts with `OK`, `WARN`, `FAIL`, or `INFO`:

- The host pid runs `node dist/cli.js --workspace` and descends from the launcher that `launch` started.
- The host opened the scratch `database.sqlite`.
- The frontend and backend ports listen in the host pid.
- `/health` returns `{"ok":true}`, and the frontend serves `<title>OpenDucktor Web</title>`.
- The data has at least 2 workspaces with a repository on disk, 1 open task, and 1 workspace session. A `--empty` run gets a `WARN` here.
- The checkout did not change since launch. A `WARN` here means that host, CLI, and MCP edits are not loaded yet.
- `INFO` lines give the version of each agent runtime that is ready so far, and tell if the browser session is open. A runtime can get ready some seconds after launch, so a runtime that is missing right after launch is not an error.

## Drive

### Journeys

A journey is a script in `scripts/journeys/` that drives one feature like a user and checks its end state. Each check prints one `OK` or `FAIL` line, a step that cannot go on fails at once with the name of the step, and the command exits with 1 on any failure. Each journey keeps its evidence in `evidence/<journey>/`. A step that times out also saves the page there as `failed-step.png` and its snapshot as `failed-step.txt`. A new try moves the evidence of the try before to `evidence/<journey>.previous/`.

Each journey starts in a new browser, so no state of an earlier journey stays. After a failure, the browser stays open on the failed page until the next journey, so you can look at it with `$V browser <run> snapshot -i`.

```sh
$V journey <run> all             # default seeded journeys, about 2 minutes
$V journey <run> remote-browser  # separate seeded journey that downloads Chrome for Testing
$V journey <run> tasks-kanban    # one journey
W=pocketfolio $V journey <run> tasks-kanban   # the same journey in another seeded workspace
```

A full regression pass needs two runs, because a checkout has one runner and onboarding needs an empty run. Run each command as its own step, and clean up a run only after you read its failures, because cleanup closes the failed page and deletes the data:

```sh
$V launch <run>
$V journey <run> all                          # passes with: OK   all seeded journeys passed
$V cleanup <run>
$V launch <run>-empty --empty
$V journey <run>-empty onboarding             # passes with: OK   journey onboarding passed
$V cleanup <run>-empty
```

agent-browser can print a warning that its Chrome is old. Ignore it. Do not run `agent-browser install`, because other agents use the same Chrome.

- After a change, run `$V journey <run> all` to find regressions in the journeys that exist. The `Code` column of [features/README.md](features/README.md) tells which journeys cover a source folder.
- `runner-transfer` needs an isolated OpenCode chat in `verify-scratch`. Run it by name with the [runner setup](features/runners.md#move-an-opencode-chat).
- `onboarding` needs a run launched with `--empty`. `session-start` bills real model usage, so `all` skips it: run it only with the user's approval and with `MODEL` set (see [features/agent-sessions.md](features/agent-sessions.md)).
- Run [remote-browser](features/remote-browser.md) before cleanup for changes to live tabs. Each run downloads Chrome for Testing into a new runner folder, so `all` skips it.
- [features/README.md](features/README.md) maps each feature to its journeys. A feature file gives the user path, what the journey checks, and the gotchas. Prove every entry point that the file lists for the behavior that you change.
- A flaky journey is a bug. Fix its wait or its data at the cause. Do not run it again in the hope that it passes. A `FAIL` line that names a data problem, such as a transcript that the runtime deleted or a Codex thread of another run, tells you what to change. Do that, then run it again.
- When a journey fails, decide if the app or the journey is wrong before you change either. The `FAIL` line names the step or the check, and the evidence folder shows the page. To show that a change causes the failure, run the journey once without the change and once with it. To keep the change while you do that, save it with `git diff -- <files> > build/verify-openducktor/<run>/change.patch`, remove it with `git checkout -- <files>`, run the journey, then put it back with `git apply build/verify-openducktor/<run>/change.patch` and run the journey again. A host, CLI, or MCP change needs `$V stop <run>` and `$V launch <run>` after each switch. Report an app bug to the user, and keep the journey as it is.
- A new journey counts as proof only after it failed once against a broken feature. Copy the feature file with `cp <file> build/verify-openducktor/<run>/before-break`, change the code so that the feature breaks, run the journey and see its `FAIL` line, restore the file with `cp build/verify-openducktor/<run>/before-break <file>`, and run the journey again. The copy keeps your own changes to the file, which `git checkout` would delete. Vite reloads a change in `packages/frontend` or `packages/frontend-core` at once. A host, CLI, or MCP change needs `$V stop <run>` and `$V launch <run>` after the break and after the restore. Record the break in [features/README.md](features/README.md).

### Write a journey

Put the script in `scripts/journeys/<name>.sh`. `journey all` runs it unless `EXPLICIT_JOURNEYS` in `odt-verify` lists it. Describe it in the feature file of its feature: a new feature gets a new file and a row in [features/README.md](features/README.md), and a sub-feature gets a paragraph in the file of its feature.

```sh
# Journey <name>: <what it does>. Proves <the end state>.
pick_seeded_workspace                      # sets W, unless the user set it
count_tasks() { db_value "select count(*) from tasks t join workspaces w using (workspace_id) where w.workspace_name = $(sql_string "$W")"; }
before=$(count_tasks)
open_board "$W"
open_new_task_details "$W"                 # New task, the Task type, the default workflow
title="Verify $(date +%s)"
fill_field "Title *" "$title"
press "Create task"
# The dialog closes before the host saves the task, so wait for its card.
wait_for "the card of '$title' shows" --fn "[...document.querySelectorAll('article')].some((a) => a.textContent.includes($(js_string "$title")))"
ab screenshot "$E/01-after.png" >/dev/null
expect_equal "tasks of '$W'" "$((before + 1))" "$(count_tasks)"
```

- `odt-verify` sources the script inside its `journey` command, under `set -euo pipefail`. A command that fails without `|| fail "<what to do>"` ends the journey with no `FAIL` line. Do not assign the names `journey` and `failed`.
- In scope: `$E` (the evidence folder), `$W`, `$RUN`, `$CONFIG_DIR`, `$REPO_DIR`, and `$WORKSPACE_NAME` (`verify-scratch`).
- Steps (`scripts/lib/ui.sh`): `ab <agent-browser args>`, `eval_text <js>`, `open_app <path>`, `press <name>`, `fill_field <label> <text>`, `wait_for <step> <wait args>`, `dismiss_toasts`, and `js_string <value>`. `JS_PAGE_STILL` (before a click), `JS_ALL_STILL` (before a screenshot), and `JS_ENABLED_BUTTON` are conditions for `wait --fn`. `JS_NAME`, `JS_TEXT`, and `JS_FIELD` read names, text, and fields in your own conditions.
- Data and checks (`scripts/lib/journey.sh` and `odt-verify`): `db_value <sql>`, `sql_string <value>`, `json_value <file> <expression>`, `mcp_call <tool> [json]`, `count_workspaces [id]`, `pick_seeded_workspace`, `open_board <workspace>`, `open_new_task_details <workspace>`, `open_edit_task <title>`, `ensure_scratch_workspace`, `expect_equal <what> <expected> <actual>`, `expect_true <what> <command...>`, `expect_no_error_card`, `snapshot_region_has <file> <region> <text>`, `info`, and `fail`.
- `press` clicks buttons, also buttons with the role radio, tab, or switch. For another control, such as a menu option, wait for it and for `JS_PAGE_STILL`, then click it with `ab find role <role> click --name <name> --exact`. `toggle_label` in `kanban-label-filter.sh` shows how.
- The app asks `Do you trust this repository?` when it opens a workspace with shared files. `open_app` and `open_board` answer `Open without trusting`, so no command of a real repository runs. When a script selects a workspace in another way, call `open_without_trusting` after it.
- A journey starts only when each agent runtime is ready, because a runtime that fails opens Diagnostics over the page. The `FAIL` line names the runtime.
- A journey that needs special data, such as tasks with labels, picks its workspace with its own SQL and keeps the `W` rule: a `W` that the user set wins.
- `db_value` prints bare rows with `|` between the values. `$V db` prints a header and columns.
- Give each new row a unique value, such as a time stamp in a title, so a second try finds its own row. A journey must pass when it runs again in the same run.

### Single steps

For a change that no journey covers yet, drive the app step by hand, then add a journey for it.

Click buttons and fill fields with `$V press` and `$V fill`. They find the control by its accessible name, wait until the page is still and the control takes input, and close toasts that could cover it. Use `$V browser` for every other agent-browser command:

```sh
$V browser <run> open "$($V url <run>)/kanban"
$V browser <run> wait "#openducktor-startup" --state detached
$V press <run> "New task in verify-scratch"
$V press <run> "Task Standard implementation work item."
$V fill <run> "Title *" "Verify: add a greeting script"
$V browser <run> snapshot -i
$V browser <run> screenshot build/verify-openducktor/<run>/evidence/01-board.png
```

- Journeys use a 1440 by 900 page. Set it first with `$V browser <run> set viewport 1440 900`.
- The UI names almost every control. Read the names in `snapshot -i`. `$V press <run> "<workspace>"` selects a workspace on the rail. `$V press` clicks the first control with the name. When several controls share a name, such as `Open Builder session` on the cards, click a ref with `$V browser <run> click @<ref>`. A `@ref` is valid only until the next render.
- After `open`, wait until the startup splash `#openducktor-startup` is detached. It covers the page.
- Wait for the result of each action before you read it: `wait --text`, `wait --url`, or `wait --fn "<js condition>"`. Dialogs and sheets fade out, so before an "after" screenshot wait with `wait --fn "!document.querySelector('[role=dialog]')"`.
- A hidden headless tab runs no `requestAnimationFrame`. Click the chat composer before you type into it.
- Toasts show at the bottom right, above dialogs, and can cover a dialog button. Real data brings many, such as `task store ready` after a workspace switch, and some never close by themselves. `$V press` closes them first and prints each one, so its output keeps them as evidence. `$V dismiss-toasts <run>` does the same alone.
- The comments of `scripts/lib/ui.sh` explain the waits of `$V press` and `$V fill`. Read them when a raw agent-browser click lands on another element or a fill fails with `not_editable`.

Data, read-only:

```sh
$V db <run> "select id, title, status from tasks"          # host database: tasks, workspaces, sessions
$V runner-db <run> "select workspace_id, repo_path from checkouts"   # runner database
$V db <run> "pragma table_info(task_sessions)"              # columns of a table
git -C build/verify-openducktor/<run>/scratch/repo log --oneline --all
```

Task worktrees of `verify-scratch` go to `<CONFIG_DIR>/worktrees/verify-scratch/<task-id>`. The seeded tasks keep their worktrees in the seed dir, for example `~/.openducktor-dev/worktrees/<workspace>/<task-id>`.

MCP: `$V mcp <run> <tool> '<json arguments>'` calls one `odt_*` tool through `packages/openducktor-mcp`, as an external agent does. It runs the source, so it needs no build. The agents that OpenDucktor starts connect to the host over HTTP instead. The server starts without a workspace, so give `"workspaceId"` to each workspace tool. It prints the result as JSON and exits with 1 on a tool error.

## Evidence

Evidence goes to `build/verify-openducktor/<run>/evidence/`. Git ignores it, and cleanup keeps it. Copy it out of the checkout before you delete the worktree.

- `launch` writes `launcher.log`. `stop` copies the host logs to `host-logs/`.
- Name your files in journey order: `01-board-before.png`, `02-create-form.png`, `03-task-row.txt`.
- Drive the real user path: the UI controls, or the MCP tools that an agent calls. A direct database write or a host test endpoint proves nothing.
- Capture the action and its result: one screenshot or snapshot before the action and one after.
- Prove each side effect too: the database row, the file or branch in the scratch repository, or the MCP reply. Save the output: `$V db <run> "<sql>" > build/verify-openducktor/<run>/evidence/03-task-row.txt`.
- Keep tokens out of evidence. `<CONFIG_DIR>/runtime/dev-instances/<instance>/mcp-bridge.json` holds a host token.

## Cleanup

Run `$V cleanup <run>` after each run, also after a failed one. It is done when it prints `OK   evidence kept in ...` with the file list.

- It sends SIGINT to the process group of its own launcher, and waits up to 45 seconds for the host and its agent runtimes to stop.
- It closes the browser session of the run and copies the host logs to evidence.
- It deletes `scratch/` (the data copy, the scratch repository, and the `verify-scratch` worktrees) and keeps `evidence/`. The seed dir and the real repositories stay as they are.

`$V stop <run>` does the first two steps only and keeps `scratch/` for a later `launch`. After a stop, `launcher.log` ends with `error: script "dev" exited with code 130`: that is the SIGINT of the stop, not an error.

## Electron

Use Electron only for shell behavior that the web runner does not have. The helper does not cover it, and no run of this skill has proven it yet. It opens a visible window, so ask the user first.

1. Use a config dir that no other host uses: `C=$PWD/build/verify-openducktor/<run>/scratch/electron-config; mkdir -p "$C"`.
2. Run `OPENDUCKTOR_CONFIG_DIR="$C" bun run electron:dev:cdp` in the background and read `[electron:dev] CDP endpoint: http://127.0.0.1:<port>`.
3. The printed port can be wrong. Confirm it with `lsof -a -p <Electron main pid> -iTCP -sTCP:LISTEN` and `curl http://127.0.0.1:<port>/json/version`.
4. Connect with `agent-browser --session odt-verify-<run>-electron connect <port>`. Use this session only, and close it when you stop Electron.
5. Stop with SIGINT to the pid that you started, before `$V cleanup <run>` deletes its config dir. Run only one Electron dev instance per worktree.

## Helpers

- `scripts/odt-verify`: every command above. `$V help` prints the usage. It holds the run state, the host lifecycle, the host checks, and the `journey` command.
- `scripts/lib/seed.sh`: the scratch repository, the seed copy, and the data counts. Update `prepare_copy` when a migration changes `host_settings`, `remote_access_listener`, `remote_access_web_origins`, `tasks.remove_worktree_on_close`, or `workspace_sessions.pull_request_merge_action`, or when `chat.autoResumeAfterUsageLimits` moves in `config.json`.
- `scripts/lib/ui.sh`: the browser steps of `press`, `fill`, `dismiss-toasts`, `onboard`, and `add-scratch`. Each wait names its step in its `FAIL` line.
- `scripts/lib/runner.sh`: the second runner of the runner journeys. It starts, stops, and removes it.
- `scripts/lib/journey.sh`: the checks (`expect_equal`, `expect_true`) and the shared steps of the journeys.
- `scripts/journeys/<journey>.sh`: one journey each. `odt-verify` sources it with the run paths, the browser steps, and `E`, its evidence folder.
- `scripts/mcp-call.ts`: the stdio MCP client that `$V mcp` runs.
