# Agent sessions

A workspace session is a chat with an agent runtime in a workspace. A role session (Spec, Planner, Builder, QA) runs on a task, and a Builder session gets its own Git worktree and branch. The sidebar lists the sessions, and the Sessions page shows each transcript next to the diff panel of its working directory.

## Sub-features

- Sidebar: `Needs you`, `Running`, and `Recent` groups, the session list scope (`Show sessions of <workspace>`, `Show sessions of all workspaces`), and `Show every session`.
- Session page `/sessions?workspace=<id>&kind=workspace&session=<id>`: the title, the transcript, the composer with the model picker, `Archive`, and the right panel with `Diffs` and `Files`.
- Start dialog `Start <role> session`: the target branch, the model picker `Select model, ...`, `MCP servers`, `Goal mode`, `Customize first message`, `Cancel`, `Run in background`, and `Start session`.
- New session: `More actions for <workspace>`, then `New session`. The page has the `Message composer`, the model picker `Select model, ...`, `Send message`, `Discard`, the panel buttons `Show bottom panel` and `Show right panel`, and the options `Work location`, `Target branch`, `Role`, and `MCP servers`.
- Task card: depending on the task state, `Open <role> session` for each role with a session. Since PR #1440, some cards show other actions instead.
- Task details sheet: the workflow step buttons (`Spec`, `Planner`, `Builder`, `QA`), which open the session of that role, plus `Start <role>` and `More`.

## How to get to it (user POV)

1. Click a session in the `Recent` group of the sidebar. The transcript opens.
2. To open the session of a role, open the task details sheet and click the workflow step of that role, for example `Builder`.
3. To start a chat, open `More actions for <workspace>`, click `New session`, pick a model, type a message, and click `Send message`.

## Driving it with odt-verify

Five journeys. The first two only read, so they are safe in a seeded workspace.

- `$V journey <run> workspace-session` (`scripts/journeys/workspace-session.sh`) selects a workspace whose newest session was idle for an hour and does not use Codex. Set `W` to choose another workspace with the same checks. The journey uses the first workspace session in `Recent` and stops if that session uses Codex. It checks that the same preview stays open over Snooze and Archive and that Escape closes the tooltip and the preview. It then opens the session and checks the session row, the working directory, and the transcript. A missing transcript or an error card fails the journey.
- `$V journey <run> task-session` (`scripts/journeys/task-session.sh`) picks the open seeded task with the newest Builder session that fits its checks (set `W` to choose the workspace): the session is the newest Builder session of the task, which the `Builder` step opens, it was idle for an hour and does not use Codex, the task title is unique in its workspace, the task uses the built-in workflow `openducktor-spec-plan-build` (a custom workflow can name its build step otherwise, such as `Refactor`), and its worktree has commits against the target branch. A workspace with no such task fails with a message that names the four conditions. It opens `Open details for <title>`, then the workflow step `Builder`, and checks the URL (`kind=task`, the task ID, `agent=build`), the transcript, the count of `Branch changes`, the button `Open task worktree in <terminal>`, and that the session shows no error card.
- `$V journey <run> session-draft-panels` (`scripts/journeys/session-draft-panels.sh`) opens both panels on the draft page of a new session in `verify-scratch` and runs a command in its terminal. It checks that the terminal works in the scratch repository, that the panels and the command stay after a reload, and that `Discard` asks, then stops the command. It sends no message, so it bills no usage.
- `$V journey <run> no-project-draft` (`scripts/journeys/no-project-draft.sh`) moves the draft of a new session in `verify-scratch` to No project and back. It checks that the repository options leave and come back, that `Files` opens only after the first message, and that the draft creates no workspace on the host. It sends no message, so it bills no usage.
- `MODEL="<model name>" $V journey <run> session-start` (`scripts/journeys/session-start.sh`) starts a workspace session in `verify-scratch` and gets a real reply. It bills real model usage, so `journey all` skips it. Run it only with the user's approval, and set `MODEL` to the name of a cheap model in the picker, for example `Haiku 5.5`. It sends a message whose answer is `DONE`, and checks the reply, one new session row, and that the session works in the scratch repository.

Evidence goes to `evidence/<journey>/`.

## Gotchas

- A seeded session runs in a real repository or worktree. A message in its composer starts a real agent turn there. Use `verify-scratch` sessions for messages.
- Opening a seeded session attaches its runtime thread to the run. A Codex thread that another app holds shows the error card "thread/resume failed ... already has an active writer". Another verify run that opened the same session counts too. So the session journeys pick no Codex session, and parallel runs can open the same Claude or OpenCode session. When `W` leads to a Codex session that another app holds, the journey prints a hint: set `W` to another workspace, or stop the other run.
- A seeded session can show `This turn stopped before it finished.` with `Resume`, or `Message queue paused` with `Resume queue`. Both start a real agent turn, so do not click them.
- `Branch changes` shows `No changes against <target>` and no count badge when the branch has no commits against its target.
- A host error of a session shows as an error card, `article[data-notification-attention-kind=error]`. The session journeys fail on it and print its text.
- A transcript loads only while its saved working directory exists. A session whose worktree is gone shows an error, the same as in the development app.
- The `Branch changes` tab gets its count badge (`aria-label="<n> files"`) after the transcript loads, because the host compares the task branch with its target first.
- The model picker stays open after a choice, over the composer. The journey closes it with Escape. Its effort buttons show only on hover, so the journey keeps the default effort.
- A seeded run copies the default model, so `Start session` and `Send message` can be enabled at once. Click them only with the user's approval.
- OpenDucktor refuses to start a No project session while its data folder is in a Git repository, and a run keeps its data in the checkout. To start one, set `ODT_VERIFY_ROOT` to a folder outside each repository for every `$V` command of the run, for example `export ODT_VERIFY_ROOT="$HOME/Downloads/odt-verify"`. Evidence goes there too. Delete the folder when you are done.
- `MCP servers` shows `Loading…` while the runtime lists its servers.
- `Archive` and the close dialog of a task can remove a worktree and a branch. Use them only in `verify-scratch`, and read each dialog first.
