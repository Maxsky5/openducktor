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

Onboarding shows only with an empty config dir. Start the run with `$V launch <run> --empty`. `$V onboard <run>` drives the whole path with the scratch repository and workspace name `verify-scratch`, then saves `evidence/onboard-kanban.png`. To prove a change inside one step, drive the steps by hand:

```sh
$V browser <run> set viewport 1440 900
$V browser <run> open "$($V url <run>)/"
$V browser <run> wait "#openducktor-startup" --state detached
$V browser <run> wait --text "Set up your local coding workspace"
$V browser <run> find role button click --name "Configure coding agents" --exact
$V browser <run> wait --fn "!document.documentElement.classList.contains('onboarding-stage-transition')"
$V browser <run> snapshot -i
```

Repeat the wait and the click for each step. The end state that proves it:

- The URL is `/kanban`, the heading `Kanban Board` shows, and the sidebar has the button `verify-scratch`.
- `$V db <run> "select workspace_id, workspace_name, default_target_branch from workspaces"` gives `verify-scratch | verify-scratch | main`.
- `$V runner-db <run> "select workspace_id, repo_path from checkouts"` gives the path of `scratch/repo`.

## Gotchas

- Each step change runs a view transition. While it runs, the class `onboarding-stage-transition` on `<html>` covers the page and a click fails with "covered by html.onboarding-stage-transition". Wait for the class to go before each click.
- A new step renders its buttons after a short delay. Wait for the button before `find` clicks it. `$V onboard` waits for an enabled button with that name.
- Onboarding saves its step. A second `onboard` on the same run starts in the middle and fails. Use a new run.
- `Choose This Folder` stays disabled until `Load path` lists the folder.
- The workspace step fills `Workspace name` with the folder name shortly after it renders. A fill before that gives a merged name such as `repoverify-scratch`. Wait until the field has a value, then fill it.
- The coding agents step shows the executables of the user's machine. The run starts every enabled runtime with the user's own configuration.
- The models step can show `Select a model` for the default model. Then `Start <role>` dialogs also show `Select a model` until you pick one.
