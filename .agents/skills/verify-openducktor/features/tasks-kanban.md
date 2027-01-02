# Tasks on the Kanban board

The user creates a task, sees it as a card in a lane, finds it, and opens its details. Tasks live in the `tasks` and `task_labels` tables of the host database.

## Sub-features

- Create task dialog: step 1 picks the type (`Feature`, `Bug`, `Task`). A workspace with more than one workflow then shows the step `Workflow` (radio group `Workflows`, default `Spec, Plan, Build`, button `Continue`). The details step sets `Title *`, `Priority *`, `Remove worktree on close`, the description (`Visual` or `Markdown` editor), and labels.
- Board: one lane region for each status of the workflow, such as `Backlog lane` and `Done lane`. When `kanban.emptyColumnDisplay` is `hidden` (Settings, `Kanban`), empty lanes do not show. A new task goes to `Backlog lane` with status `open`.
- Card: an `article` with the title, the runner, and the labels. Its top line has the type icon, the short task ID, the pull request, the source issue, and the priority bars. The card has the buttons `Issue type: <type>` and `Priority: <priority>`, plus `Open details for <title>`, `Copy task ID`, and `Open workflow actions menu`. Other buttons depend on the task state, for example `Start <role>`, `Open <role> session`, `PR #<n>`, or `Approve Task`.
- Search and filters: the `Search tasks` box, the `Labels`, `Type`, and `Priority` menus, the `Task card view` choice (`Normal`, `Compact`), and `Refresh Tasks`. The journey `kanban-label-filter` covers the `Labels` menu and `Clear`. No journey covers the search box and the `Type` and `Priority` menus yet. The card view is a global app setting: the `Kanban` section of Settings and the command palette actions `Task cards: Normal` and `Task cards: Compact` change it too.
- Task details sheet: the workflow, `DESCRIPTION`, `ARTIFACTS`, `Add artifact`, `Edit`, `Start <role>`, and `More`.
- Live update: a task that another client creates (MCP, a second browser) shows without a reload.

## How to get to it (user POV)

1. Pick the workspace in the rail on the left, then click `New task in <workspace>` in the sidebar.
2. Pick a type, fill the title, and click `Create task`.
3. The card shows in the Backlog lane. Click its title button to open the details sheet.

## Driving it with odt-verify

Run `$V journey <run> tasks-kanban` (`scripts/journeys/tasks-kanban.sh`). It picks the seeded workspace with the most open tasks; set `W` to the name of another workspace to choose it. It creates a task with a time-stamped title and the label `verify` through the dialog, and checks:

- The card shows in `region "Backlog lane"`. The journey waits for the card in that lane, because the toast `Task created` also shows the title.
- The task row has status `open`, type `task`, priority `2`, the description, and the label `verify`.
- The task count of the workspace grows by one.

Evidence of `tasks-kanban` goes to `evidence/tasks-kanban/`. A new task writes only the data copy of the run. To drive one step by hand, copy its line from the script and run it through `odt-verify`: `press "<name>"` becomes `$V press <run> "<name>"`, `fill_field "<label>" "<text>"` becomes `$V fill <run> "<label>" "<text>"`, and `ab <args>` becomes `$V browser <run> <args>`.

Run `$V journey <run> task-card-view` (`scripts/journeys/task-card-view.sh`) for the `Task card view` choice. It uses the same seeded workspace and `W`. It sets Compact and then Normal with the board toggle, sets Compact with the `Kanban` section of Settings, and sets Normal with the command palette action `Task cards: Normal`. It checks:

- Compact: no card shows its short task ID, and the average card height drops by more than 10%.
- Normal: every card shows its short task ID, and the average card height comes back within 2%.
- `kanban.taskCardView` in `<CONFIG_DIR>/config.json` has the choice after each save, and the board shows Compact after a reload.
- Settings saves only on `Save settings`.

The journey saves Settings only with `verify-scratch` selected, because `Save settings` also saves the selected repository. It adds `verify-scratch` when it is missing, and it ends on Normal. Evidence goes to `evidence/task-card-view/`.

Run `$V journey <run> kanban-label-filter` (`scripts/journeys/kanban-label-filter.sh`) for the `Labels` menu. It picks the seeded workspace with the most open tasks that have a label; set `W` to choose another. It reads the task IDs of the cards, and takes the label that the most cards have, but not all cards. It leaves out the labels `verify` and `mcp`, which other journeys add. It picks the label in the menu, clears it in the menu, picks it again, and clicks `Clear`. It only reads data. It checks:

- With the label selected, the cards are the cards whose task has the label in `task_labels`, and the menu option of the label is the only checked option.
- After each clear, the board shows all of the cards from before.

When the cards differ, the journey prints the extra and the missing cards. It selects one label only: for a change to how several selected labels combine, also select two labels by hand.

Evidence goes to `evidence/kanban-label-filter/`. `01-cards.txt` gives the label, all card IDs, and the IDs of the cards with the label.

Run `$V journey <run> task-dialog-close` (`scripts/journeys/task-dialog-close.sh`) for the close of the task dialog. It works in `verify-scratch` and adds it when it is missing. Three times, it creates a task, saves a title change through `Edit task`, and closes a new form with the footer `Close`. A sampler reads the dialog every 4 ms from the click until the dialog leaves the page. It checks:

- `Create task` and `Save changes` close the dialog within 100 ms of the click. A fast host can reply within this time too, so the tests with a held host reply in `task-create-modal-exit.test.tsx` prove that the close does not wait for the host.
- The closing dialog keeps its title and description, and its footer shows no error.
- The task rows have the new title and the changed title, and the closed form creates no task.

Evidence goes to `evidence/task-dialog-close/`. `samples.txt` has one line for each flow, and `timeline-<flow>.json` has its samples.

Run `$V journey <run> task-save-failure` (`scripts/journeys/task-save-failure.sh`) for a failed background save. It works in `verify-scratch`. The host rejects a description that references an image with no staged image, so the journey stages a real image and adds such a reference in the `Markdown` editor. It does this for `Create task` and then for `Save changes` of the new task. It checks:

- The failure message (`Could not create task`, `Could not update task`) has the action `Reopen`.
- `Reopen` opens the same dialog again, with the typed title, the staged image, and the host error in the footer. A new task opens on its details step.
- After the reference is removed, the save works, and `task_assets` has the staged images.

Evidence goes to `evidence/task-save-failure/`.

## Gotchas

- Sonner opens the toast stack under the pointer and moves its buttons. Point at a toast action with `find role button hover`, wait for `JS_PAGE_STILL`, then click it. A direct click can land on the toast body.
- The task details sheet also has `role=dialog`. To wait for the end of the task dialog, read the dialog content, not the role.
- Task IDs use the start of the workspace ID, for example `fairnest-<4 characters>`.
- The rail buttons have the workspace names. The `New task in <name>` button shows which workspace the board shows.
- Moving a card to another lane changes the task status. Move only `verify-scratch` tasks, as the skill rules say.
- The `Visual` editor turns a file name such as `hello.sh` into the link `[hello.sh](http://hello.sh)` in the stored description. Use plain words, or the `Markdown` editor, when the exact text matters.
- The type buttons come from the default workflow of the workspace. A custom workflow can rename a type or leave out `task`. Then the journey fails at the step `button 'Task Standard implementation work item.' is enabled`; set `W` to another workspace.
- The `Workflow` step shows only when the workspace can use more than one workflow. The journey handles both cases.
- agent-browser does not find `[contenteditable=true]`. Quote the attribute value: `[contenteditable="true"]`.
- The filter menus open in a popover with `role=dialog`. Its values are `role=option` elements, not buttons, so `$V press` cannot click them. Click a value with `$V browser <run> find role option click --name <value> --exact`. A click keeps the menu open; `Escape` closes it. `aria-checked` tells if a value is selected.
- With a selection, the name of the menu button changes, for example from `Labels` to `Labels: auth`, and the button `Clear` shows.
- The `Labels` menu lists the labels of the cards on the board only. The board does not show the tasks that closed more than `kanban.doneVisibleDays` days ago.
- A lane with 30 or more cards renders only the cards near the view. Then a count of the `article` elements is less than the count of the cards in the lane, and `kanban-label-filter` fails with a message that names the counts: set `W` to another workspace.
