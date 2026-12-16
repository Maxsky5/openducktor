---
name: verify-openducktor
description: Launch a scratch OpenDucktor web runner from this checkout and drive it like a user, headless with agent-browser, its SQLite databases, and the dev MCP server, to prove a change in the real app. Use to verify, demo, or screenshot a frontend, host, or MCP change.
---

# Verify OpenDucktor

A verification run is one scratch web runner (`bun run dev` of `packages/openducktor-web`) with its own config dir and its own scratch Git repository. You drive it like a user and keep the evidence on disk.

The web runner serves the same `packages/frontend` UI and `packages/host` host as the Electron app. Use it for every UI, host, and MCP feature. Only Electron shell behavior (preload, shell IPC, native menus, window chrome) needs the [Electron](#electron) path.

Run all commands from the repository root. The helper prints its usage with `help`:

```sh
V=.agents/skills/verify-openducktor/scripts/odt-verify
$V help
```

## Rules

- Start a host only with `$V launch`. The installed app gives its agent shells `OPENDUCKTOR_CONFIG_DIR=~/.openducktor`, so a bare `bun run browser:dev` opens the production database. The helper sets a scratch config dir and checks with `lsof` that the host opened it.
- Run one web runner per checkout. `bun run dev` rebuilds `packages/openducktor-web/dist`, and a live runner of the same checkout loads files from it. `launch` refuses when such a runner is live. Ask the user about a runner that you did not start.
- Drive the browser only with `$V browser <run>`. It uses the headless agent-browser session `odt-verify-<run>`. The other sessions belong to other agents.
- Read the text of each confirm dialog before you confirm it. Close and archive dialogs can remove worktrees and branches.
- Agent runtimes are real. Claude, Codex, and OpenCode use the user's own authentication and bill real usage. Start an agent session only when the change needs one, and tell the user.

## Launch

Preconditions: `bun install` is done, and `bun`, `node` 24.14 or later, `cargo`, `git`, `sqlite3`, `lsof`, `curl`, and `agent-browser` are on `PATH`.

1. Pick a run name of lowercase letters, digits, and hyphens, for example `tasks-create-1`.
2. Run `$V launch <run>`. It creates `build/verify-openducktor/<run>/`, commits one file to `scratch/repo`, starts `bun run dev` in its own process group, and waits for the `Instance: browser-...` ready line. The first launch of a checkout also compiles the Rust module of `packages/process-native`: about 10 seconds on a warm Cargo cache, some minutes on a cold one. Later launches take about 5 seconds.
3. Launch is done when it prints `OK   run '<run>' is ready` and the `FRONTEND_URL`, `BACKEND_URL`, `INSTANCE_ID`, `HOST_PID`, `CONFIG_DIR`, `SCRATCH_REPO`, and `EVIDENCE_DIR` lines. It has then checked the process tree, the database path, `/health`, and the page title.
4. Run `$V onboard <run>`. A fresh config dir shows onboarding. This command opens the scratch repository as workspace `verify-scratch` through the onboarding UI and closes the welcome tour. It is done when it prints `OK   workspace 'verify-scratch' is open on the Kanban board`. Skip this step only when you prove onboarding itself: see [features/onboarding.md](features/onboarding.md).

When launch fails, it stops what it started and prints `FAIL` with the cause. Read `evidence/launcher.log`. When `onboard` fails, run `$V cleanup <run>` and launch a new run, because onboarding continues from its saved step.

To load host, CLI, or MCP edits, run `$V stop <run>` and then `$V launch <run>`. The scratch config and repository stay, so the workspace and tasks stay too. Vite reloads frontend edits without a restart.

## Doctor

Run `$V doctor <run>` first when anything looks wrong. It only reads. Exit code 0 means the run is worth driving. Each line starts with `OK`, `WARN`, `FAIL`, or `INFO`:

- The host pid runs `node dist/cli.js --workspace` and descends from the launcher that `launch` started.
- The host opened the scratch `database.sqlite`.
- The frontend and backend ports listen in the host pid.
- `/health` returns `{"ok":true}`, and the frontend serves `<title>OpenDucktor Web</title>`.
- The checkout did not change since launch. A `WARN` here means that host, CLI, and MCP edits are not loaded yet.
- `INFO` lines give the version of each ready agent runtime and tell if the browser session is open.

## Drive

Each feature file in [features/README.md](features/README.md) gives the user path, the commands, and the end state that proves the feature. Drive every entry point that the file lists for the behavior that you prove.

Browser, with any agent-browser command:

```sh
$V browser <run> open "$($V url <run>)/kanban"
$V browser <run> wait "#openducktor-startup" --state detached
$V browser <run> snapshot -i
$V browser <run> find role button click --name "New task in verify-scratch" --exact
$V browser <run> find label "Title *" fill "Verify: add a greeting script"
$V browser <run> screenshot build/verify-openducktor/<run>/evidence/01-board.png
```

- Find controls by accessible name with `find role <role> ... --name "<name>" --exact` or `find label`. The UI names almost every control. A `@ref` from `snapshot -i` is valid only until the next render.
- `find` fails at once when no element matches. First wait for the result of the previous action: `wait --text`, `wait --url`, or `wait --fn "<js condition>"`.
- After `open`, wait until the startup splash `#openducktor-startup` is detached. It covers the page.
- Dialogs and sheets fade out. Before an "after" screenshot, wait with `wait --fn "!document.querySelector('[role=dialog]')"`.
- A hidden headless tab runs no `requestAnimationFrame`. Click the chat composer before you type into it.

Data, read-only:

```sh
$V db <run> "select id, title, status from tasks"          # host database: tasks, workspaces, sessions
$V runner-db <run> "select workspace_id, repo_path from checkouts"   # runner database
git -C build/verify-openducktor/<run>/scratch/repo log --oneline --all
```

Task worktrees go to `<CONFIG_DIR>/worktrees/verify-scratch/<task-id>`.

MCP: `$V mcp <run> <tool> '<json arguments>'` calls one `odt_*` tool through `dist/openducktor-mcp.js`, as an external agent does. It uses workspace `verify-scratch`, prints the result as JSON, and exits with 1 on a tool error.

## Evidence

Evidence goes to `build/verify-openducktor/<run>/evidence/`. Git ignores it, and cleanup keeps it. Set `ODT_VERIFY_ROOT` to move the run folders, for example out of a worktree that will be deleted.

- `launch` writes `launcher.log`. `stop` copies the host logs to `host-logs/`.
- Name your files in journey order: `01-board-before.png`, `02-create-form.png`, `03-task-row.txt`.
- Drive the real user path: the UI controls, or the MCP tools that an agent calls. A direct database write or a host test endpoint proves nothing.
- Capture the action and its result: one screenshot or snapshot before the action and one after.
- Prove each side effect too: the database row, the file or branch in the scratch repository, or the MCP reply. Save the output: `$V db <run> "<sql>" > build/verify-openducktor/<run>/evidence/03-task-row.txt`.
- Keep tokens out of evidence. `<CONFIG_DIR>/runtime/dev-instances/<instance>/mcp-bridge.json` holds a host token.

## Cleanup

Run `$V cleanup <run>` after each run, also after a failed one. It is done when it prints `OK   evidence kept in ...` with the file list.

- It sends SIGINT to the process group of its own launcher, and waits up to 45 seconds for the host and its agent runtimes to stop.
- It closes the browser session `odt-verify-<run>` and copies the host logs to evidence.
- It deletes `scratch/` (config dir, scratch repository, task worktrees) and keeps `evidence/`.

`$V stop <run>` does the first two steps only and keeps `scratch/` for a later `launch`.

## Electron

Use Electron only for shell behavior that the web runner does not have. The helper does not cover it, and no run of this skill has proven it yet. It opens a visible window, so ask the user first.

1. Use a config dir that no other host uses: `C=$PWD/build/verify-openducktor/<run>/scratch/electron-config; mkdir -p "$C"`.
2. Run `OPENDUCKTOR_CONFIG_DIR="$C" bun run electron:dev:cdp` in the background and read `[electron:dev] CDP endpoint: http://127.0.0.1:<port>`.
3. The printed port can be wrong. Confirm it with `lsof -a -p <Electron main pid> -iTCP -sTCP:LISTEN` and `curl http://127.0.0.1:<port>/json/version`.
4. Connect with `agent-browser --session odt-verify-<run>-electron connect <port>`.
5. Stop with SIGINT to the pid that you started, before `$V cleanup <run>` deletes its config dir. Run only one Electron dev instance per worktree.

## Helpers

- `scripts/odt-verify`: every command above. `$V help` prints the usage.
- `scripts/mcp-call.ts`: the stdio MCP client that `$V mcp` runs.
