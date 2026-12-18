# Agent sessions

A workspace session is a chat with an agent runtime in a workspace. A role session (Spec, Planner, Builder, QA) runs on a task, and a Builder session gets its own Git worktree and branch. The sidebar lists the sessions, and the Sessions page shows each transcript next to the diff panel of its working directory.

## Sub-features

- Sidebar: `Needs you`, `Running`, and `Recent` groups, the session list scope (`Show sessions of <workspace>`, `Show sessions of all workspaces`), and `Show every session`.
- Session page `/sessions?workspace=<id>&kind=workspace&session=<id>`: the title, the transcript, the composer with the model picker, `Archive`, and the right panel with `Diffs` and `Files`.
- Start dialog `Start <role> session`: the target branch, the model picker `Select model, ...`, `MCP servers`, `Goal mode`, `Customize first message`, `Cancel`, `Run in background`, and `Start session`.
- Task card: `Open <role> session` for each role that has a session, for example `Open Builder session`.
- Task details sheet: `Start <role>`, `Open <role>`, and the `Spec`, `Planner`, `Builder`, and `QA` buttons of the workflow.

## How to get to it (user POV)

1. Click a session in the `Recent` group of the sidebar. The transcript opens.
2. To start a role session, click `Start Builder` on a task card or in the task details sheet. Pick a model and click `Start session`.

## Driving it with odt-verify

Browse a seeded session. This journey only reads, so it is safe in a seeded workspace.

```sh
R=<run>; E=build/verify-openducktor/$R/evidence
$V browser $R set viewport 1440 900
$V browser $R open "$($V url $R)/kanban"
$V browser $R wait "#openducktor-startup" --state detached
$V browser $R snapshot -i > $E/20-sidebar.txt
```

Pick one button in `region "Recent"` of `20-sidebar.txt`. Its name is `<title>, Workspace session, <workspace>, Idle, <runtime> runtime`. Then:

```sh
$V press $R "<full button name>"
$V browser $R wait --url "**/sessions?*session=*"
$V browser $R wait --fn "document.querySelectorAll('main article').length >= 2"
$V browser $R screenshot $E/21-session.png
$V browser $R get url > $E/22-session-url.txt
$V db $R "select id, runtime_kind, working_directory from workspace_sessions where id = '<session id from the URL>'" > $E/23-session-row.txt
```

The end state that proves it:

- The URL has `kind=workspace` and the session ID, and the heading shows the session title.
- The transcript shows the user message and the agent reply as `article` elements, with no "unavailable" error.
- The right panel shows the changes of the working directory in `23-session-row.txt`.

Open a task session. A seeded task session runs in its task worktree, for example `~/.openducktor-dev/worktrees/<workspace>/<task-id>`. Pick a task whose Builder worktree exists:

```sh
$V db $R "select w.workspace_name, t.title, s.working_directory from task_sessions s join tasks t on t.workspace_id = s.workspace_id and t.id = s.task_id join workspaces w on w.workspace_id = t.workspace_id where t.status != 'closed' and s.role = 'build' group by t.id"
```

Check that the folder exists (`test -d <working_directory>`), then:

```sh
R=<run>; W=<workspace name>; T="<task title>"; E=build/verify-openducktor/$R/evidence
$V browser $R open "$($V url $R)/kanban"
$V browser $R wait "#openducktor-startup" --state detached
$V press $R "$W"
$V browser $R wait --text "$T"
$V browser $R snapshot -i > $E/24-board.txt
REF=$(grep -F -A10 "article \"$T" $E/24-board.txt | sed -n 's/.*button "Open Builder session" \[ref=\(e[0-9]*\)\].*/\1/p' | sed -n 1p)
$V browser $R click "@$REF"
$V browser $R wait --url "**/sessions?*kind=task*"
$V browser $R wait --fn "document.querySelectorAll('main article').length >= 2"
$V browser $R wait --fn "[...document.querySelectorAll('[role=tab]')].some((t) => t.textContent.startsWith('Branch changes') && t.querySelector('[aria-label\$=\" files\"], [aria-label\$=\" file\"]'))"
$V browser $R screenshot $E/25-task-session.png
$V browser $R get url > $E/26-task-session-url.txt
$V browser $R snapshot > $E/27-task-session.txt
```

The end state that proves it:

- `26-task-session-url.txt` has `kind=task`, the task ID, and `agent=build`.
- The transcript shows the Builder conversation, and the header shows the workflow steps of the task.
- `27-task-session.txt` has the tab `Branch changes <n> files` of the task branch and the button `Open task worktree in <terminal>`.

Start a session only in `verify-scratch` (`$V add-scratch <run>`), and ask the user first: the runtime uses their authentication and bills real usage. The start dialog steps:

```sh
$V press $R "Start Builder"
$V browser $R wait --text "Start Builder session"
$V browser $R snapshot -i > $E/30-start-dialog.txt
$V browser $R find role button click --name "Select model,"
$V browser $R snapshot -i
```

To leave without a start, close the picker with `$V browser $R press Escape`, then run `$V press $R "Cancel"`. To start, pick a model from the snapshot, click `Start session`, and wait for the transcript. The end state that proves it:

- `$V db $R "select * from task_sessions"` has a row for the task.
- `git -C build/verify-openducktor/$R/scratch/repo worktree list` shows a worktree under `<CONFIG_DIR>/worktrees/verify-scratch/<task-id>`.
- The sidebar lists the session, and the transcript shows the first agent reply.

## Gotchas

- A seeded session runs in a real repository or worktree. A message in its composer starts a real agent turn there. Use `verify-scratch` sessions for messages.
- A transcript loads only while its saved working directory exists. A session whose worktree is gone shows an error, the same as in the development app.
- No run of this skill has started a session yet. The browse journeys and the dialog steps are proven; `Start session` is not.
- The `Branch changes` tab gets its count badge (`aria-label="<n> files"`) after the transcript loads, because the host compares the task branch with its target first.
- Every card with a Builder session has a button `Open Builder session`. Take the `@ref` from the `article` of your task, as the journey does.
- The model picker is named `Select model, <runtime>, <model>, ...` when the workspace has a default model, and `Select model, Select a model` when it has none. A seeded run copies the default model, so `Start session` is enabled at once. Click it only with the user's approval.
- `MCP servers` shows `Loading…` while the runtime lists its servers.
- `Archive` and the close dialog of a task can remove a worktree and a branch. Use them only in `verify-scratch`, and read each dialog first.
