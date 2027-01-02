# Settings

The Settings dialog holds the app settings and the settings of the selected repository. App settings go to `<CONFIG_DIR>/config.json`. Workspace settings go to the host database.

## Sub-features

- App sections: `General`, `Keyboard shortcuts`, `Appearance`, `Remote control`, `Runners`, `Git`, `Models`, `Agent runtimes`, `Repositories`, `System prompts`, `Reusable prompts`, `Custom agent roles`, `Sessions`, `Notifications`, `Kanban`, `Autopilot`.
- Repository sections, for the repository in `Repository: <name>`: `Configuration`, `Scripts`, `Git`, `Agents`, `Repository prompts`.
- `Configuration` regions: `Workspace` (`Name`, `Tile letters`, `Tile color`, `ID`) and `Branches` (`Branch prefix`, `Default target branch`).
- In `Runners`, select a computer and a repository to check its `Repository folder` and `Worktree folder`. See [runners.md](runners.md).
- In `Models`, each change saves at once. The `Runner` picker opens on `All runners`, and one runner shows its exceptions. `Roles` shows the roles that use the default model.
- Each runner change saves when you confirm it, without `Save settings`. In `Repositories`, `Save settings` saves and closes the dialog. `Cancel` drops the changes.

## How to get to it (user POV)

1. Click `Settings` at the bottom of the sidebar.
2. Pick a section on the left.
3. Change a field and click `Save settings`.

## Driving it with odt-verify

Run `$V journey <run> settings` (`scripts/journeys/settings.sh`). `Save settings` saves the whole dialog, also the selected repository, and some repository settings save files into the repository. So the journey saves only with `verify-scratch` selected, also for an app setting, and adds `verify-scratch` first when it is missing. It changes the tile letters to `VX`, or to `VY` when they are `VX` already, and checks:

- The `workspaces` row has the new letters.
- The rail tile of `verify-scratch` shows them.

Evidence goes to `evidence/settings/`. For an app setting, read the changed key in `<CONFIG_DIR>/config.json`, for example `kanban.taskCardView`.

## Gotchas

- The dialog opens on the `Configuration` section of the selected repository.
- Two buttons have the name `Git`: one app section and one repository section. Use the snapshot `@ref` to pick the right one.
- `Remote control` opens a network listener of the scratch host. Turn it off again before cleanup.
