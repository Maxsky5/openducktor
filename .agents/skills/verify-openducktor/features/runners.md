# Runners

A runner is a computer that runs the agents of a host. The host has its own runner with the name of its computer, and the user can connect more computers in Settings. The host saves each runner in the `runners` table of the host database.

## Sub-features

- `Runners` lists each runner with its status: `Online`, `Offline`, `Recovering`, or `Revoked`.
- `Connect runner` turns on Remote control when it is off, then shows the command and a token that works once.
- `Reconnect` shows the start command of an offline runner, or a recovery token for a revoked runner.
- The menu `Manage <name>` has `Rename`, `Copy runner ID`, and `Revoke access`. The runner of the host has no `Revoke access`.

## How to get to it (user POV)

1. Click `Settings` at the bottom of the sidebar, then `Runners`.
2. Click `Connect runner`, and run the command on the other computer.

## Driving it with odt-verify

The second runner is the CLI of this checkout with its own config dir in `scratch/`. The host sees it as another computer. `scripts/lib/runner.sh` holds the steps: `connect_runner`, `start_runner`, `stop_runner`, `wait_for_runner_status`, and `press_runner_menu`.

- `$V journey <run> runner-connection` (`scripts/journeys/runner-connection.sh`) connects a runner with the command and the token of the dialog, and gives it a name that no other runner has. It checks the `runners` row. It stops the runner and checks `Offline`, then starts it again without a token and checks `Online` with the same row.
- `$V journey <run> runner-revoke` (`scripts/journeys/runner-revoke.sh`) connects a runner and revokes its access. It checks `Revoked`, the saved revocation, the stop of the runner, and that a new start fails.
- `$V journey <run> session-draft-runner` (`scripts/journeys/session-draft-runner.sh`) connects a runner, links `verify-scratch` to a copy of its repository there, and starts a command in the terminal of a new session draft. It moves the draft to the second runner and checks that the app asks first, that the command stops, and that the next terminal opens in the folder of that runner. It then stops the runner and discards the draft.
- `$V journey <run> runner-default-action` (`scripts/journeys/runner-default-action.sh`) connects a runner, links `verify-scratch` to a copy of its repository there, and adds two actions on the runner of the host. It makes one the default, which asks to use it on all runners, and gives the other to all runners with `Use on all runners`. It checks the `workspace_actions` rows and the default action of both runners, also after Settings opens again.

Evidence goes to `evidence/<journey>/`, with the output of the runner in `runner.log`. The screenshots show the token as dots.

## Move an OpenCode chat

Use a disposable chat. The move removes the native session from the source runner and can delete its isolated worktree and branch.

1. Launch a new run with `OPENCODE_DB="$PWD/build/verify-openducktor/<run>/scratch/source.db" $V launch <run> --empty`. Use the same `OPENCODE_DB` for the OpenCode CLI. Run `$V journey <run> onboarding`.
2. Import a test export with `opencode session import --standalone --directory "$PWD/build/verify-openducktor/<run>/scratch/repo" <export.json>`. In `More actions for verify-scratch`, select `Import session from an external runtime`. Select OpenCode and import the chat. Use a chat with a model available on both runners.
3. Set `SESSION_ID` to the value of `session` in the chat URL. Run `SESSION_ID="$SESSION_ID" $V journey <run> runner-transfer`. The journey connects another runner with a separate OpenCode database and links a clone of the scratch repository.
4. The journey uses `Move to another runner` in the chat header. It checks the two full paths before it moves the chat to the new runner and back. After each move, it checks the confirmation, the saved runner, the native session ID and the cleanup records. It sends no message.

## Gotchas

- The runner credential goes to the login keychain on macOS. The journeys delete their entry `OpenDucktor Runner` at the end, also after a failed step.
- The journeys turn on Remote control on a network address of this computer with a free port, because a runner cannot use a loopback address there. They turn it off at the end. After a failed step it stays on until `$V cleanup <run>`.
- The runner starts the agent runtimes of the user, but no session. It bills nothing.
- A connected runner stays in the data copy as `Offline` or `Revoked`, so Settings lists more runners after each try.
- To check two real computers, use the `openducktor runner` steps of [the web runner guide](../../../../docs/web-runner.md#connect-a-runner).
