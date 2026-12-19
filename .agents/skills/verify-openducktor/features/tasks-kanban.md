# Tasks on the Kanban board

The user creates a task, sees it as a card in a lane, finds it, and opens its details. Tasks live in the `tasks` and `task_labels` tables of the host database.

## Sub-features

- Create task dialog: step 1 picks the type (`Feature`, `Bug`, `Task`). A workspace with more than one workflow then shows the step `Workflow` (radio group `Workflows`, default `Spec, Plan, Build`, button `Continue`). The details step sets `Title *`, `Priority *`, `Remove worktree on close`, the description (`Visual` or `Markdown` editor), and labels.
- Board: eight lane regions, `Backlog lane` to `Done lane`. A new task goes to `Backlog lane` with status `open`.
- Card: an `article` with the title, type, priority, and task ID, plus `Open details for <title>`, `Copy task ID`, and `Open workflow actions menu`. Other buttons depend on the task state, for example `Start <role>`, `Open <role> session`, `PR #<n>`, or `Approve Task`.
- Search and filters: the `Search tasks` box, the `Labels`, `Type`, and `Priority` menus, the `Task card view` choice (`Normal`, `Compact`), and `Refresh Tasks`.
- Task details sheet: the workflow, `DESCRIPTION`, `ARTIFACTS`, `Add artifact`, `Edit`, `Start <role>`, and `More`.
- Live update: a task that another client creates (MCP, a second browser) shows without a reload.

## How to get to it (user POV)

1. Pick the workspace in the rail on the left, then click `New task in <workspace>` in the sidebar.
2. Pick a type, fill the title, and click `Create task`.
3. The card shows in the Backlog lane. Click its title button to open the details sheet.

## Driving it with odt-verify

Run `$V journey <run> tasks-kanban` (`scripts/journeys/tasks-kanban.sh`). It picks the seeded workspace with the most open tasks; set `W` to the name of another workspace to choose it. It creates a task with a time-stamped title and the label `verify` through the dialog, and checks:

- The card shows in `region "Backlog lane"`.
- The task row has status `open`, type `task`, priority `2`, the description, and the label `verify`.
- The task count of the workspace grows by one.

Evidence goes to `evidence/tasks-kanban/`. A new task writes only the data copy of the run. To drive one step by hand, copy its `$V press`, `$V fill`, or `ab` line from the script and run it with `$V browser <run>` in place of `ab`.

## Gotchas

- Task IDs use the start of the workspace ID, for example `fairnest-<4 characters>`.
- The rail buttons have the workspace names. The `New task in <name>` button shows which workspace the board shows.
- Moving a card to another lane changes the task status. Move only `verify-scratch` tasks, as the skill rules say.
- The `Visual` editor turns a file name such as `hello.sh` into the link `[hello.sh](http://hello.sh)` in the stored description. Use plain words, or the `Markdown` editor, when the exact text matters.
- The type buttons come from the default workflow of the workspace. A custom workflow can rename a type or leave out `task`. Then the journey fails at the step `button 'Task Standard implementation work item.' is enabled`; set `W` to another workspace.
- The `Workflow` step shows only when the workspace can use more than one workflow. The journey handles both cases.
- agent-browser does not find `[contenteditable=true]`. Quote the attribute value: `[contenteditable="true"]`.
