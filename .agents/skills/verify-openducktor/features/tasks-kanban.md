# Tasks on the Kanban board

The user creates a task, sees it as a card in a lane, finds it, and opens its details. Tasks live in the `tasks` and `task_labels` tables of the host database.

## Sub-features

- Create task dialog: step 1 picks the type (`Feature`, `Bug`, `Task`). A workspace with more than one workflow then shows the step `Workflow` (radio group `Workflows`, default `Spec, Plan, Build`, button `Continue`). The details step sets `Title *`, `Priority *`, `Remove worktree on close`, the description (`Visual` or `Markdown` editor), and labels.
- Board: eight lane regions, `Backlog lane` to `Done lane`. A new task goes to `Backlog lane` with status `open`.
- Card: an `article` with the title, type, priority, and task ID, plus `Open details for <title>`, `Copy task ID`, `Start <role>`, and `Open workflow actions menu`.
- Search and filters: the `Search tasks` box, the `Labels`, `Type`, and `Priority` menus, the `Task card view` choice (`Normal`, `Compact`), and `Refresh Tasks`.
- Task details sheet: the workflow, `DESCRIPTION`, `ARTIFACTS`, `Add artifact`, `Edit`, `Start <role>`, and `More`.
- Live update: a task that another client creates (MCP, a second browser) shows without a reload.

## How to get to it (user POV)

1. Pick the workspace in the rail on the left, then click `New task in <workspace>` in the sidebar.
2. Pick a type, fill the title, and click `Create task`.
3. The card shows in the Backlog lane. Click its title button to open the details sheet.

## Driving it with odt-verify

Use a seeded workspace with tasks, so the board looks like real use. A new task writes only the data copy of the run. Pick the workspace name `W` from this list:

```sh
$V db <run> "select w.workspace_name, count(t.id) as open_tasks from workspaces w left join tasks t on t.workspace_id = w.workspace_id and t.status != 'closed' where w.closed = 0 group by 1"
```

```sh
R=<run>; W=<workspace name>; E=build/verify-openducktor/$R/evidence
$V browser $R set viewport 1440 900
$V browser $R open "$($V url $R)/kanban"
$V browser $R wait "#openducktor-startup" --state detached
$V browser $R find role button click --name "$W" --exact
$V browser $R wait --fn "[...document.querySelectorAll('button')].some((b) => b.getAttribute('aria-label') === 'New task in $W')"
$V db $R "select count(*) as tasks from tasks t join workspaces w using (workspace_id) where w.workspace_name = '$W'" > $E/01-task-count-before.txt
$V browser $R screenshot $E/01-board-before.png
$V browser $R find role button click --name "New task in $W" --exact
$V browser $R wait --text "Choose the task category"
$V browser $R find role button click --name "Task Standard implementation work item." --exact
$V browser $R wait --fn "!!document.querySelector('[role=radiogroup][aria-label=Workflows], [contenteditable=true]')"
if [ "$($V browser $R is visible '[role="radiogroup"][aria-label="Workflows"]')" = true ]; then $V browser $R find role button click --name "Continue" --exact; fi
$V browser $R wait '[contenteditable="true"]'
$V browser $R find label "Title *" fill "Verify: add a greeting script"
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
$V db $R "select t.id, t.title, t.description, t.status, t.issue_type, t.priority, l.label from tasks t join workspaces w using (workspace_id) left join task_labels l on l.workspace_id = t.workspace_id and l.task_id = t.id where w.workspace_name = '$W' and t.title = 'Verify: add a greeting script'" > $E/04-task-row.txt
$V db $R "select count(*) as tasks from tasks t join workspaces w using (workspace_id) where w.workspace_name = '$W'" > $E/05-task-count-after.txt
```

The end state that proves it:

- `03-board-after.txt` has a new `article` inside `region "Backlog lane"`, next to the seeded cards. Its name starts with the title and holds `TaskP2`, the task ID, and the label.
- `04-task-row.txt` has one row with status `open`, issue type `task`, priority `2`, and label `verify`.
- `05-task-count-after.txt` is one more than `01-task-count-before.txt`.
- For the details sheet, click `Open details for <title>` and wait for the heading with the title.

## Gotchas

- Task IDs use the start of the workspace ID, for example `fairnest-<4 characters>`.
- The rail buttons have the workspace names. The `New task in <name>` button shows which workspace the board shows.
- Moving a seeded task to another lane changes its status, and Autopilot can then start an agent in the real repository. Move tasks only in `verify-scratch`.
- The `Visual` editor turns a file name such as `hello.sh` into the link `[hello.sh](http://hello.sh)` in the stored description. Use plain words, or the `Markdown` editor, when the exact text matters.
- The `Workflow` step shows only when the workspace can use more than one workflow. A run with one workflow goes from the type to the details. The journey handles both.
- The description editor mounts after the step text shows. Wait for `[contenteditable="true"]` before you click it. Quote the attribute value: agent-browser does not find `[contenteditable=true]`.
- `Create task` stays disabled until the title has text.
- The name `Create task` belongs to the dialog heading and to the submit button. Use `find role button`, not `find text`.
