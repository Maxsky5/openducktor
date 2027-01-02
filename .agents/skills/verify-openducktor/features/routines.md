# Routines

A Routine is a saved prompt with a schedule. At each due time, the host starts a new workspace session with the prompt.

## User path

- The **Routines** icon at the bottom of the sidebar, or **Routines** in the command palette, opens `/routines`. The page shows the Routines of every open workspace.
- **New Routine** and **Edit** open the same form. The row menu and the details have **Run now**, **Pause** or **Resume**, and **Delete**.
- A row opens the details with the history. **Open session** opens the session of a run.
- An agent can list, create, change, and delete Routines with the `odt_*_routine` tools. The user approves each change in the session, and the chat shows a card with the current state, the switch, the row menu, and **Open**, which shows the details over the chat.

## Journey

`routines` creates a Routine for a date in 2099 in `verify-scratch`, pauses it with the switch of its row, and deletes it. It checks the next run in the form and in the row, the state in the row, and the saved rows. It also checks that the dialog does not cut the skill menu of the prompt, and that the history and the details show no skeleton and no other text before their content, or while the details close. No session starts, so it bills nothing.

## Check by hand

These paths start real sessions. Use only `verify-scratch`, a cheap model, and the approval of the user.

- **A due time:** create a Routine with the cron expression `* * * * *`. Its history shows **Started** within one minute. Pause it at once.
- **An agent change:** ask the agent of a session to create a Routine. One request shows with the full prompt. Leave it open for more than 6 minutes, then approve it. The Routine is saved, and the agent gets the result. Repeat this for each changed runtime, because each one limits a tool call at a different place.
- **A late start:** stop the run with `odt-verify stop`, wait past two due times, and launch it again. The earlier due time is **Missed**, and the latest one starts.

Read the results with `$V db <run> "select result, reason, due_at_ms, started_at_ms from routine_runs"`.
