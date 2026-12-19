# Agent sessions

A workspace session is a chat with an agent runtime in a workspace. A role session (Spec, Planner, Builder, QA) runs on a task, and a Builder session gets its own Git worktree and branch. The sidebar lists the sessions, and the Sessions page shows each transcript next to the diff panel of its working directory.

## Sub-features

- Sidebar: `Needs you`, `Running`, and `Recent` groups, the session list scope (`Show sessions of <workspace>`, `Show sessions of all workspaces`), and `Show every session`.
- Session page `/sessions?workspace=<id>&kind=workspace&session=<id>`: the title, the transcript, the composer with the model picker, `Archive`, and the right panel with `Diffs` and `Files`.
- Start dialog `Start <role> session`: the target branch, the model picker `Select model, ...`, `MCP servers`, `Goal mode`, `Customize first message`, `Cancel`, `Run in background`, and `Start session`.
- New session: `More actions for <workspace>`, then `New session`. The page has the `Message composer`, the model picker `Select model, ...`, `Send message`, `Discard`, and the options `Work location`, `Target branch`, `Role`, and `MCP servers`.
- Task card: depending on the task state, `Open <role> session` for each role with a session. Since PR #1440, some cards show other actions instead.
- Task details sheet: the workflow step buttons (`Spec`, `Planner`, `Builder`, `QA`), which open the session of that role, plus `Start <role>` and `More`.

## How to get to it (user POV)

1. Click a session in the `Recent` group of the sidebar. The transcript opens.
2. To open the session of a role, open the task details sheet and click the workflow step of that role, for example `Builder`.
3. To start a chat, open `More actions for <workspace>`, click `New session`, pick a model, type a message, and click `Send message`.

## Driving it with odt-verify

Three journeys. The first two only read, so they are safe in a seeded workspace.

- `$V journey <run> workspace-session` (`scripts/journeys/workspace-session.sh`) opens the newest workspace session of a seeded workspace from the sidebar (set `W` to choose the workspace). It checks the session row, that its working directory exists, and that no "unavailable" transcript error shows.
- `$V journey <run> task-session` (`scripts/journeys/task-session.sh`) picks the open seeded task with the newest Builder session whose worktree exists. It opens `Open details for <title>`, then the workflow step `Builder`, and checks the URL (`kind=task`, the task ID, `agent=build`), the transcript, the count of `Branch changes`, and the button `Open task worktree in <terminal>`.
- `MODEL="<model name>" $V journey <run> session-start` (`scripts/journeys/session-start.sh`) starts a workspace session in `verify-scratch` and gets a real reply. It bills real model usage, so `journey all` skips it. Run it only with the user's approval, and set `MODEL` to the name of a cheap model in the picker, for example `Haiku 5.5`. It sends a message whose answer is `DONE`, and checks the reply, one new session row, and that the session works in the scratch repository.

Evidence goes to `evidence/<journey>/`.

## Gotchas

- A seeded session runs in a real repository or worktree. A message in its composer starts a real agent turn there. Use `verify-scratch` sessions for messages.
- A transcript loads only while its saved working directory exists. A session whose worktree is gone shows an error, the same as in the development app.
- The `Branch changes` tab gets its count badge (`aria-label="<n> files"`) after the transcript loads, because the host compares the task branch with its target first.
- The model picker stays open after a choice, over the composer. The journey closes it with Escape. Its effort buttons show only on hover, so the journey keeps the default effort.
- A seeded run copies the default model, so `Start session` and `Send message` can be enabled at once. Click them only with the user's approval.
- `MCP servers` shows `Loading…` while the runtime lists its servers.
- `Archive` and the close dialog of a task can remove a worktree and a branch. Use them only in `verify-scratch`, and read each dialog first.
