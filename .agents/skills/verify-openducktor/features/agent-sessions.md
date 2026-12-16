# Agent sessions

A role session (Spec, Planner, Builder, QA) runs an agent runtime on a task. A Builder session gets its own Git worktree and branch. The Sessions page lists the sessions and shows each transcript.

## Sub-features

- Start dialog `Start <role> session`: the target branch (`main`), the model picker `Select model, ...`, `MCP servers`, `Goal mode`, `Customize first message`, `Cancel`, `Run in background`, and `Start session`.
- Sidebar: `Needs you` and `Running` groups, `Show every session`, and the session list scope.
- Sessions page `/sessions`, with filters such as `/sessions?kind=task&agent=build`.
- Task details sheet: `Start <role>` and the `Spec`, `Planner`, `Builder`, and `QA` buttons of the workflow.

## How to get to it (user POV)

1. On a task card, click `Start Builder`. The task details sheet has the same button.
2. In the dialog, pick a model and click `Start session`.
3. The session opens. Its transcript streams, and the sidebar lists it under `Running`.

## Driving it with odt-verify

Precondition: one task exists (see [tasks-kanban.md](tasks-kanban.md)). Ask the user before `Start session`: the runtime uses the user's authentication and bills real usage.

```sh
R=<run>; E=build/verify-openducktor/$R/evidence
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

- No run of this skill has started a session yet. The dialog steps above are proven; `Start session` and the end state are not.
- `Start session` and `Run in background` stay disabled until a model is selected. A fresh workspace can have no default model.
- `MCP servers` shows `Loading…` while the runtime lists its servers.
- Cancel the dialog with `Cancel`. Closing a task or archiving a session opens a confirm dialog that removes the worktree and branch by default. Read it first.
