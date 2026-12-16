# Tasks on the Kanban board

The user creates a task, sees it as a card in a lane, finds it, and opens its details. Tasks live in the `tasks` and `task_labels` tables of the host database.

## Sub-features

- Create task dialog: step 1 picks the type (`Feature`, `Bug`, `Task`). Step 2 sets `Title *`, `Priority *`, `Remove worktree on close`, the description (`Visual` or `Markdown` editor), and labels.
- Board: eight lane regions, `Backlog lane` to `Done lane`. A new task goes to `Backlog lane` with status `open`.
- Card: an `article` with the title, type, priority, and task ID, plus `Open details for <title>`, `Copy task ID`, `Start <role>`, and `Open workflow actions menu`.
- Search and filters: the `Search tasks` box, the `Labels`, `Type`, and `Priority` menus, the `Task card view` choice (`Normal`, `Compact`), and `Refresh Tasks`.
- Task details sheet: the workflow, `DESCRIPTION`, `ARTIFACTS`, `Add artifact`, `Edit`, `Start <role>`, and `More`.
- Live update: a task that another client creates (MCP, a second browser) shows without a reload.

## How to get to it (user POV)

1. Click `New task in verify-scratch` in the sidebar.
2. Pick a type, fill the title, and click `Create task`.
3. The card shows in the Backlog lane. Click its title button to open the details sheet.

## Driving it with odt-verify

Precondition: `$V onboard <run>` is done.

```sh
R=<run>; E=build/verify-openducktor/$R/evidence
$V browser $R screenshot $E/01-board-before.png
$V browser $R find role button click --name "New task in verify-scratch" --exact
$V browser $R wait --text "Choose the task category"
$V browser $R find role button click --name "Task Standard implementation work item." --exact
$V browser $R wait --text "Add a title and description"
$V browser $R find label "Title *" fill "Verify: add a greeting script"
$V browser $R wait '[contenteditable="true"]'
$V browser $R click '[contenteditable="true"]'
$V browser $R keyboard type "Print a greeting from a shell script."
$V browser $R find placeholder "Type a label and press Enter" fill "verify"
$V browser $R press Enter
$V browser $R screenshot $E/02-create-form.png
$V browser $R find role button click --name "Create task" --exact
$V browser $R wait --fn "!document.querySelector('[role=dialog]')"
$V browser $R wait --text "Verify: add a greeting script"
$V browser $R snapshot -i > $E/03-board-after.txt
$V browser $R screenshot $E/03-board-after.png
$V db $R "select id, title, description, status, issue_type, priority from tasks" > $E/04-task-row.txt
$V db $R "select task_id, label from task_labels" >> $E/04-task-row.txt
```

The end state that proves it:

- `03-board-after.txt` has an `article` inside `region "Backlog lane"` whose name starts with the title and holds `TaskP2`, the task ID, and the label.
- `04-task-row.txt` has one row with status `open`, issue type `task`, and priority `2`, and one `task_labels` row with label `verify`.
- For the details sheet, click `Open details for <title>` and wait for the heading with the title.

## Gotchas

- Task IDs use the start of the workspace ID: `verify-scr-<4 characters>`.
- The `Visual` editor turns a file name such as `hello.sh` into the link `[hello.sh](http://hello.sh)` in the stored description. Use plain words, or the `Markdown` editor, when the exact text matters.
- The description editor mounts after the step text shows. Wait for `[contenteditable="true"]` before you click it. Quote the attribute value: agent-browser does not find `[contenteditable=true]`.
- `Create task` stays disabled until the title has text.
- The name `Create task` belongs to the dialog heading and to the submit button. Use `find role button`, not `find text`.
