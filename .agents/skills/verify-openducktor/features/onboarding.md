# First-run onboarding and workspace

A host with an empty config dir opens on `/onboarding`. The user confirms the agent runtimes, sets notifications, and opens a local Git repository as the first workspace. The app then shows the Kanban board and a welcome tour.

## Sub-features

- Welcome step: `Configure coding agents` starts the flow.
- Coding agents step: one region for each runtime (OpenCode, Codex, Claude, Antigravity) with an `Enabled` switch, an `Executable path` box, and `Browse`. `Scan for coding agents` detects the executables again.
- Notifications step: `Allow notifications`, test buttons, sound, and delivery choices for each kind of agent activity.
- Workspace step: a folder browser (`Open path`, `Load path`, `Choose This Folder`), the Git provider choice (`No provider`, GitHub, GitLab, Azure DevOps, or `Skip Git provider setup`), `Workspace name` and `Default target branch`, then the default models.
- Welcome tour: nine slides with `Next` and `Close`.
- Later workspaces: the rail button `Open repository` opens the dialog `Open a repository`. It has `Choose repository folder`, then the same folder, provider, name, and model steps, and a list to reopen closed workspaces. `$V add-scratch <run>` drives it on a seeded run.

## How to get to it (user POV)

1. Start the app with an empty config dir. The page goes to `/onboarding`.
2. Click `Configure coding agents`, `Continue to notifications`, and `Continue to workspace`.
3. Type the repository folder in `Open path`, click `Load path`, then `Choose This Folder`.
4. Click `Skip Git provider setup`, type a `Workspace name`, click `Continue to models`, then `Open repository`.
5. Close the tour. The Kanban board shows.

## Driving it with odt-verify

Onboarding shows only with an empty config dir. Start the run with `$V launch <run> --empty`, then run `$V journey <run> onboarding` (`scripts/journeys/onboarding.sh`). It runs `$V onboard`, which drives the whole path with the scratch repository and the workspace name `verify-scratch`, and checks:

- The `workspaces` row is `verify-scratch | verify-scratch | main` (ID, name, target branch).
- The runner holds the path of `scratch/repo` for `verify-scratch`.

Evidence goes to `evidence/onboarding/`: `onboard-start.png` before the first step and `onboard-kanban.png` at the end. `$V onboard <run>` alone writes the same files to `evidence/`. To prove a change inside one step, drive the steps by hand with `$V press <run> "<button>"` and `$V fill <run> "<label>" "<text>"`. `$V press` waits for each button and for the end of the step transition before it clicks.

## Gotchas

- Onboarding saves its step. A second `onboard` on the same run starts in the middle and fails. Use a new run.
- `Choose This Folder` stays disabled until `Load path` lists the folder.
- The workspace step fills `Workspace name` with the folder name shortly after it renders. A fill before that gives a merged name such as `repoverify-scratch`. Wait until the field has a value, then fill it.
- The coding agents step shows the executables of the user's machine. The run starts every enabled runtime with the user's own configuration.
- The models step can show `Select a model` for the default model. Then `Start <role>` dialogs also show `Select a model` until you pick one.
