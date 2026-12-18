# Settings

The Settings dialog holds the app settings and the settings of the selected repository. App settings go to `<CONFIG_DIR>/config.json`. Workspace settings go to the host database.

## Sub-features

- App sections: `General`, `Keyboard shortcuts`, `Appearance`, `Remote control`, `Git`, `Agent runtimes`, `Repositories`, `System prompts`, `Reusable prompts`, `Custom agent roles`, `Sessions`, `Notifications`, `Kanban`, `Autopilot`.
- Repository sections, for the repository in `Repository: <name>`: `Configuration`, `Scripts`, `Git`, `Agents`, `Repository prompts`.
- `Configuration` regions: `Workspace` (`Name`, `Tile letters`, `Tile color`, `ID`), `Folders` (`Repository folder`, `Worktree folder`), and `Branches` (`Branch prefix`, `Default target branch`).
- `Save settings` saves and closes the dialog. `Cancel` drops the changes.

## How to get to it (user POV)

1. Click `Settings` at the bottom of the sidebar.
2. Pick a section on the left.
3. Change a field and click `Save settings`.

## Driving it with odt-verify

Precondition: `$V add-scratch <run>` is done, so `verify-scratch` is the selected workspace. Some repository settings save files into the repository, so change settings only on `verify-scratch`. This journey changes its tile letters.

```sh
R=<run>; E=build/verify-openducktor/$R/evidence
$V browser $R find role button click --name "Settings" --exact
$V browser $R wait --text "Repository folder"
$V browser $R screenshot $E/40-settings-before.png
$V browser $R find label "Tile letters" fill "VX"
$V browser $R find role button click --name "Save settings" --exact
$V browser $R wait --fn "!document.querySelector('[role=dialog]')"
$V browser $R screenshot $E/41-sidebar-after.png
$V db $R "select workspace_id, abbreviation from workspaces" > $E/42-workspace-row.txt
```

The end state that proves it:

- The dialog closes, and the workspace tile in the sidebar rail shows `VX` instead of `VS`.
- `42-workspace-row.txt` has `verify-scratch | VX`.
- For an app setting, read the changed key in `<CONFIG_DIR>/config.json`, for example `kanban.taskCardView`.

## Gotchas

- The dialog opens on the `Configuration` section of the selected repository.
- Two buttons have the name `Git`: one app section and one repository section. Use the snapshot `@ref` to pick the right one.
- `Remote control` opens a network listener of the scratch host. Turn it off again before cleanup.
