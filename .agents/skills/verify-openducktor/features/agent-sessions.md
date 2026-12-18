# Agent sessions

A workspace session is a chat with an agent runtime in a workspace. A role session (Spec, Planner, Builder, QA) runs on a task, and a Builder session gets its own Git worktree and branch. The sidebar lists the sessions, and the Sessions page shows each transcript next to the diff panel of its working directory.

## Sub-features

- Sidebar: `Needs you`, `Running`, and `Recent` groups, the session list scope (`Show sessions of <workspace>`, `Show sessions of all workspaces`), and `Show every session`.
- Session page `/sessions?workspace=<id>&kind=workspace&session=<id>`: the title, the transcript, the composer with the model picker, `Archive`, and the right panel with `Diffs` and `Files`.
- Start dialog `Start <role> session`: the target branch, the model picker `Select model, ...`, `MCP servers`, `Goal mode`, `Customize first message`, `Cancel`, `Run in background`, and `Start session`.
- Task details sheet: `Start <role>` and the `Spec`, `Planner`, `Builder`, and `QA` buttons of the workflow.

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
$V browser $R find role button click --name "<full button name>" --exact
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

Start a session only in `verify-scratch` (`$V add-scratch <run>`), and ask the user first: the runtime uses their authentication and bills real usage. The start dialog steps:

```sh
$V browser $R find role button click --name "Start Builder" --exact
$V browser $R wait --text "Start Builder session"
$V browser $R snapshot -i > $E/30-start-dialog.txt
$V browser $R find role button click --name "Select model, Select a model" --exact
$V browser $R snapshot -i
```

Pick a model from the snapshot, then click `Start session` and wait for the transcript. The end state that proves it:

- `$V db $R "select * from task_sessions"` has a row for the task.
- `git -C build/verify-openducktor/$R/scratch/repo worktree list` shows a worktree under `<CONFIG_DIR>/worktrees/verify-scratch/<task-id>`.
- The sidebar lists the session, and the transcript shows the first agent reply.

## Gotchas

- A seeded session runs in a real repository or worktree. A message in its composer starts a real agent turn there. Use `verify-scratch` sessions for messages.
- A transcript loads only while its saved working directory exists. A session whose worktree is gone shows an error, the same as in the development app.
- No run of this skill has started a session yet. The browse journey and the dialog steps are proven; `Start session` is not.
- `Start session` and `Run in background` stay disabled until a model is selected. A new workspace can have no default model.
- `MCP servers` shows `Loading…` while the runtime lists its servers.
- `Archive` and the close dialog of a task can remove a worktree and a branch. Use them only in `verify-scratch`, and read each dialog first.
