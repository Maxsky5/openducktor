# External MCP

`@openducktor/mcp` exposes the `openducktor` MCP server outside the desktop app. It validates MCP calls and sends them to the OpenDucktor host. It never reads SQLite directly.

The runner of the machine owns the MCP host bridge. The server owns task-store readiness, task rules, and artifact writes. Desktop-managed and external MCP clients use the same bridge.

## Configure a client

Do not name the server `openducktor`. Each managed session gets a server with that name, and a global server with the same name collides with it.

Set a default workspace when one client will use one workspace:

```json
{
  "mcpServers": {
    "openducktor_external": {
      "command": "bunx",
      "args": ["@openducktor/mcp", "--workspace-id", "my-workspace"]
    }
  }
}
```

Omit `--workspace-id` when each tool call will supply `workspaceId`:

```json
{
  "mcpServers": {
    "openducktor_external": {
      "command": "bunx",
      "args": ["@openducktor/mcp"]
    }
  }
}
```

Arguments:

- `--workspace-id <workspace-id>` sets the default workspace.
- `--host-url <url>` replaces host discovery.
- `--host-token <token>` supplies the token for `--host-url`.

Environment variables:

- `ODT_WORKSPACE_ID` sets the default workspace.
- `ODT_HOST_URL` replaces host discovery.
- `ODT_HOST_TOKEN` supplies the token for `ODT_HOST_URL`.
- `OPENDUCKTOR_CHANNEL=dev` selects development discovery. Leave it unset for production.
- `OPENDUCKTOR_DEV_INSTANCE` selects the development instance printed by its server.
- `OPENDUCKTOR_CONFIG_DIR` changes the config root for the selected scope. Production defaults to `~/.openducktor`. Development defaults to `~/.openducktor-dev`.

## Host discovery

The runner starts the bridge and writes the discovery file during host startup. If this fails, the runner logs the cause, and the host continues to start runtimes. The runner publishes each bridge state (`starting`, `ready`, or `failed`) on `openducktor://runtime-changed`, and Diagnostics shows it with the cause of a failure. Operations that need the bridge fail with the same cause. The host does not try to start the bridge again. Fix the cause, then restart OpenDucktor.

Production discovery reads `runtime/mcp-bridge.json`. Development discovery requires both `OPENDUCKTOR_CHANNEL=dev` and `OPENDUCKTOR_DEV_INSTANCE`, then reads `runtime/dev-instances/<instanceId>/mcp-bridge.json`.

An empty or unknown channel fails. The MCP process does not try another channel. Sessions that OpenDucktor starts connect to `/mcp` of the bridge and do not use discovery files.

A managed session gets its `ODT_WORKSPACE_ID` from the server configuration of that session or directory, not from the shared runtime process. The [runtime integration guide](runtime-integration-guide.md#workspace-binding-of-openducktor-tools) describes the binding for each runtime.

Connect a client to a development server with:

```sh
OPENDUCKTOR_CHANNEL=dev OPENDUCKTOR_DEV_INSTANCE=<instance-id> bunx @openducktor/mcp@latest
```

## Runner and server

Each embedded or standalone runner serves its own loopback bridge. A headless server has no local MCP bridge. The server of the host runs the task, session, and workflow tools. They talk only through the runner link.

| Command or tool | Runs on | Caller |
|---|---|---|
| `/health`, `odt_workflows_mcp_ready`, `odt_workflows_mcp_connected` | Runner | None |
| `odt_browser_*`, `odt_publish_html` | Runner, which reads the saved owner with `owner.read` | Required |
| `odt_mcp_ready`, `odt_list_workspaces` | Server, through `mcp.toolInvoke` | None |
| `odt_search_tasks`, `odt_read_task`, `odt_read_task_assets`, `odt_read_task_artifacts` | Server, through `mcp.toolInvoke` | None |
| `odt_create_task`, `odt_update_task`, `odt_set_pull_request`, `odt_set_task_artifact`, `odt_delete_task_artifact`, `odt_apply_workflow_event` | Server, through `mcp.toolInvoke` | Required for managed sessions |
| [Subagent tools](#subagent-tools) | Server, through `mcp.toolInvoke` | One active managed owner on this runner |
| `odt_list_routines` | Server, through `mcp.toolInvoke` | One active managed owner on this runner |
| [Routine change tools](#routine-tools) | Server, through `routine.toolPrepare` and `routine.toolCommit`. The runner asks the user between the two requests | One active managed owner on this runner |
| `odt_list_sessions`, `odt_read_session`, `odt_send_session_message`, `odt_wait_session_reply` | Server, through `mcp.toolInvoke`. The server reads the live state, the history, the catalog, and the files of a session from its runner | Caller chain, rejected caller, or none. A send and a managed list of another workspace use it |
| Workflow designer tools | Server, through `mcp.toolInvoke` | Required |

- The runner reads the calling session and its live parent sessions into a caller chain. The server finds the saved owner in the chain.
- The server checks the tool input and the calling runner's binding to the workspace of the call. The target of a session tool can be in another workspace and on another runner, because its Session Link names its workspace. The server uses the target's saved runner for machine work. An unavailable target cannot move to the caller's machine.
- The runner sends the error payload of the server to the client unchanged.
- If the runner cannot send a call to the server, the forwarded tool fails with `The OpenDucktor server is not reachable` and the cause. The tool did not run, so the agent can call it again.
- If the link ends after the runner sent the call, the tool fails with `The result of <tool> is unknown` and the cause. The server may have run it. The agent must read the current task or session before it calls the tool again.
- When the client closes its request, the runner stops the server work of the call.
- The runner consumes the one-time approval of an OpenCode approval tool before it forwards the call. A call that the server then refuses has used its approval.

[MCP runtime security](mcp-runtime-security.md#runner-and-server) describes the trust boundary between the runner and the server.

## Startup

1. Read the default workspace from `--workspace-id` or `ODT_WORKSPACE_ID`.
2. Use an explicit host URL and token when present. Otherwise, read the selected discovery file.
3. Check the host bridge.
4. Call authenticated `odt_mcp_ready`. The reply gives the bridge version, the tool names, and the states other than `closed` in the host workflows.
5. When a default workspace exists, call `odt_list_workspaces` at the same time and require both calls to succeed.
6. Check that every required ODT tool is present.
7. Start MCP stdio only after all checks pass.

`/health` is an unauthenticated diagnostic route. MCP startup does not use it.

The process does not choose an active or first workspace. A tool uses its `workspaceId` first, then the startup default. If neither exists, the call fails.

## Tool access

Public tools:

- `odt_list_workspaces`
- `odt_create_task`
- `odt_search_tasks`
- `odt_read_task`
- `odt_read_task_assets`
- `odt_read_task_artifacts`
- `odt_set_task_artifact`
- `odt_delete_task_artifact`
- `odt_update_task`

Workflow tools on the same server:

- `odt_apply_workflow_event`
- `odt_set_pull_request`

Session tools on the same server:

- `odt_publish_html`
- `odt_list_sessions`
- `odt_read_session`
- `odt_send_session_message`
- `odt_wait_session_reply`

`odt_publish_html` publishes a titled HTML preview in the calling session from inline `html` or a local `.html` file `path`. The host validates the HTML, inlines referenced local images, and stores the preview as a workspace-scoped file under the OpenDucktor config directory. Only sessions that OpenDucktor starts get it. [HTML previews](html-previews.md) describes the viewer and its isolation rules.

Task-bound sessions with the Spec Agent, Planner Agent, Builder Agent, or QA Agent role can read any task in their startup workspace with `odt_search_tasks`, `odt_read_task`, `odt_read_task_artifacts`, and `odt_read_task_assets`. They can also create or update tasks in their startup workspace with `odt_create_task` and `odt_update_task`. They omit `workspaceId` on every call except `odt_list_sessions`.

`odt_set_task_artifact` saves both workflow and free artifacts. Managed workflow sessions can write only the workflow codes assigned to their root role:

| Role | Workflow codes |
|---|---|
| Spec | `spec` |
| Planner | `plan` |
| Builder | `spec`, `plan` |
| QA | `qaReport` |

A role can write free artifacts in its own session. An OpenDucktor subagent and its native descendants cannot change tasks, artifacts, workflows, or pull requests. The host resolves the native caller to its root session before checking workflow codes. Repository sessions and external clients have no workflow role restriction. See [artifact actions](task-workflow-actions.md#artifact-actions) for revision and approval rules.

`odt_apply_workflow_event` sends a workflow event that the task workflow declares for agents. [Send a workflow event](#send-a-workflow-event) describes it.

The host checks the native caller of each managed mutation. A task session can use `odt_set_task_artifact`, `odt_delete_task_artifact`, and `odt_apply_workflow_event` only on its own task.

The built-in `Workflow designer` role gets a second server, `openducktor_workflows`, with the workflow authoring tools. Only its sessions get it. [Workflows MCP server](workflows-mcp.md) describes it.

External clients do not get [subagent tools](#subagent-tools), [Routine tools](#routine-tools), the `odt_browser_*` tools, or `odt_publish_html`. [Browser tools](#browser-tools) describes the browser tools.

## Session tools

Every managed session gets the four session tools, whatever its role. Custom roles and chats get them too. External clients also get them. No role definition stores them: `ODT_ROLE_TOOL_NAMES` lists the tools that a role can list, and `ODT_WORKFLOW_AGENT_TOOL_NAMES` adds the session tools to it.

Every session also gets `odt_list_workspaces`, which lists the workspaces of the host: one repository each. A session can then reach the sessions of another repository, such as the backend of its frontend.

The tools act on task sessions, chats and side chats in each workspace. You can read sessions of closed tasks. Native subagents stay private to their sessions.

`odt_list_sessions` includes a side chat after its first accepted message. A direct link also works for an empty side chat until you discard it. List and read results give the parent link in `sideChat.parentLink`. A send or wait uses the child’s session link. `odt_list_sessions` lists the workspace of its `workspaceId`, or else the startup workspace of a managed session. It is the only workspace-scoped tool that a managed session can point at another workspace. The tools have no task lock.

The `session` input takes an OpenDucktor Session ID, such as `task:<taskId>:<sessionId>` or `chat:<chatId>`, or a Session Link. A Session ID names a session of the workspace of the call. A Session Link names its own workspace, so it reaches a session of another workspace. A send looks up its caller in the workspace of the call. An ID of an earlier member of a runtime handoff chain names the active session of the chain.

| Tool | Behavior |
|---|---|
| `odt_list_sessions` | Lists sessions, newest activity first. Filters by title text or task ID with `query`. Archived chats show only with `includeArchived`. Pages with `cursor`. |
| `odt_read_session` | Reads user and agent messages and never changes the session. The newest page comes first. `beforePosition`, `afterPosition`, `messageId`, and `textOffset` read other parts. A result stays within 30,000 bytes, and a `note` tells what it left out. |
| `odt_send_session_message` | Sends text to another session with the rules of a user send and steer. For a delegated child, see [Subagent tools](#subagent-tools). For other sessions, the text can use composer references such as `/command` at the start, `$skill`, and `@path` or `@"path with spaces"`. The host checks each token against the receiving session: `/goal`, a command or a skill of its runtime catalog, or a file or folder in its working directory. A known token reaches the runtime as a reference, and another token stays text. A message that starts with a command has no sender note, so the runtime runs the command, and it cannot steer. It refuses the own session, the sessions of closed tasks, and text that holds the `<openducktor_context>` envelope. It reattaches the target first, as opening a chat does, so a session that the runtime has not prepared since a host restart can take the message. It returns the `sendId`, the delivery result, and the pause reason of a paused queue. |
| `odt_wait_session_reply` | Waits up to 30 seconds for the turn that handles a send. It returns the final answer, or the status at once when the target waits for input, fails, stops, or has a paused queue. A reply longer than 4,000 characters is cut, and the result gives the fields that read its rest. |

The results hold what the agent can use, so a long list or read does not fill its context:

- A session has its `link`, its title, type, task, role, runtime, model, status, and last activity. The link is its one handle: it names its workspace, so it works in every `session` input, also for a session of another workspace. The result leaves out the session ID, the native runtime ID, and empty or false fields. Only a task session has its `workingDirectory`.
- A list result has these sessions. A read result has the session and its messages.
- A read message has its `sender`, `createdAt`, and `text`. Only a cut message has its `messageId` and `nextTextOffset`.
- A read result has `beforePosition` and `afterPosition`, which the next read passes as they are. Each is null at an end of the session.
- A send or a wait result does not repeat the session of the input.

A sent message starts with a sender note: the agent of the named session sent it, or it came through OpenDucktor tools. The [Message Context](../CONTEXT.md) codec in `packages/contracts/src/message-context.ts` writes and reads this note. The target acts with its own role, model, permissions, and working directory. A send never changes the task status or the workflow artifacts.

A wait fails while the runner of the target is offline. After the runner reconnects, a wait returns the reply of a turn that ended during the outage.

The server keeps each `sendId` in memory. A server restart forgets it, and a wait then tells the agent to read the target with `odt_read_session`. The wait call uses the bridge time limit of browser tools.

## Subagent tools

The host advertises these five tools together to managed sessions when the runner supports `live.subagents.v2`. The client checks the advertisement in `odt_mcp_ready`. Stored roles do not list these tools. The server verifies the live caller and its saved owner for each call.

| Tool | Use |
|---|---|
| `odt_list_subagent_models` | Search enabled models on the same runner and checkout. |
| `odt_start_subagent` | Start a separate session with a title, prompt, model, and fresh `clientRequestId`. |
| `odt_get_subagent` | Read a `subagentId` and optional `runId`. The default is the latest run. |
| `odt_answer_subagent_question` | Send `answers` with the child, run, and current `requestId`. |
| `odt_stop_subagent` | Stop a child and all its descendants. |

Search only when the identifiers or efforts of a model are unknown. To search, use `query` and the optional filters `runtimeKind`, `runtimeProfileId`, and `providerId`. Each search word must occur in the model name or ID. Exact matches come first.

For a complete search by name or ID, `next` can direct the agent to use the single exact match or report that the search found no model in that scope. The server omits this hint for partial matches without an exact match, ambiguous results, catalog problems, and paged results. It also omits the hint if it would exceed the page size limit.

For a mention or search result, copy `runtimeKind`, `runtimeProfileId`, `providerId`, and `modelId` into `model`. Omit the display names `modelName` and `profileName`, and the list `efforts`. The launch schema rejects extra model fields.

Each mention and search result includes `efforts` for that model and profile. Set the required `model.effort` to one of these values. If the list is empty, set `model.effort` to `null`. If the user requests an unavailable effort, report the problem. Use `"default"` only when the list includes it.

Launch and status replies use `run.model.effort` and `model.effort`, respectively. Update the server and runner together. History readers still accept previous calls with `variant`.

The page has at most eight models and fits in 4,096 UTF-8 bytes. Pass `nextCursor` as `cursor` to request more. Repeat the search if the cursor is invalid. If a catalog fails, `problem` identifies the affected scope and `remaining` counts only known matches.

This example requests a separate review. Use the actual provider and model IDs of the target.

```json
{
  "clientRequestId": "review-1",
  "title": "Check the migration",
  "prompt": "Review the uncommitted migration for data loss. Report findings with file paths.",
  "model": { "runtimeKind": "claude", "providerId": "claude", "modelId": "opus", "effort": "high" }
}
```

- A model needs `providerId`, `modelId`, and `effort`. With the same or omitted harness, the child keeps the parent profile. A different harness uses its default profile. Specify `runtimeProfileId` only when you have the exact profile ID. Never derive it from `providerId`.
- For a delegation request with `model:` references, call `odt_start_subagent` once for each selected target. A native subagent tool cannot resolve an OpenDucktor selection.
- Keep the scope, constraints and requested output in the plain text prompt. Include necessary summaries, paths or excerpts. OpenDucktor copies no parent messages or instructions.
- The child shares the checkout. Ask for file changes only when the assignment requires them.
- The default `mode` is `async`. Only `mode: "wait"` accepts `timeoutMs`, an integer from 1 to 30,000. The default wait is 30 seconds, including startup. Input, uncertainty, or timeout ends the wait early. The child can continue.
- Follow `next` when the launch reply includes it. A timeout does not cancel the run. The host delivers the result automatically. Do not poll for it.
- If the reply is lost, repeat the same request ID, title, prompt, and model. This reads the original launch. Use a new ID for new work. A retry or status read never acknowledges a result.
- A replay or a wait without a successful answer can omit previews, long question text and error details to fit the 4,096-byte limit. If `pendingInput` shows a question you can answer but `questions` is empty, read the full request with `odt_get_subagent`. A wait sends the question reference separately in this case.
- If the required fields exceed the limit, the tool gives the status, `subagentId`, and `runId` in an error. Use `odt_get_subagent` with these IDs to inspect the run.
- Once the run has a `session` link, use `odt_read_session` to inspect it. For revisions, send the same child a follow-up with `odt_send_session_message`. Only the direct parent can do this. The text stays literal. A steer joins the active run. A new turn starts another run.
- Use `odt_stop_subagent` only to cancel work. Completed children need no cleanup.
- On a runtime with the host trait `sessionOwnsProcess`, the host ends the process of a completed child. It waits until the parent read the result and the child has no work, queued message, open request, planned resume, or open subagent. The result and the transcript stay readable. A follow-up, a result of its own subagent, or a client that opens the child attaches the session again. The shell then starts in the checkout folder again. A child that the user continues stays attached.
- The user sees the child's question. Do not ask it again. Answer only a current, ordinary question when the task or the user already gives the answer. Leave decisions, private input, and approvals to the user. A message cannot answer a request.
- In `answers`, send one array per question in the order received. Use the option's `value` when present. Otherwise use its `label`. For example, `[["s"], ["Blue"]]` selects the value `s` for the first question and the label `Blue` for the second.
- The parent receives a completed wait result inline. Otherwise the server groups pending results in completion order and sends them when the parent can take input. Use `odt_read_session` with the supplied message ID and offset for a long answer.
- If the runner loses its link or the server restarts, the parent gets the results and the questions of its children after the reconnect. A run fails with the cause if no saved turn confirms its result. A question keeps its `requestId`.
- After a timeout, a question reply or a follow-up, continue other work or end the turn. The result wakes the parent. Do not poll. A child send includes a reminder in `note` unless the queue is paused or delivery is uncertain.
- Use `odt_wait_session_reply` for messages to other sessions with a `sendId` from `odt_send_session_message`. A subagent `runId` cannot identify a send.
- The host never repeats an issued delivery automatically. After an uncertain or failed delivery, the user can check both transcripts and request a resend of one result. A resend can duplicate an accepted result.

## Routine tools

Every main session that OpenDucktor starts gets these four tools, for tasks and for workspaces. The server advertises them in `odt_mcp_ready` only for a runner with the capability `mcp.routine_tools.v1`. Stored roles do not list them. They act only on the workspace of the session.

| Tool | Use | Approval of the user |
|---|---|---|
| `odt_list_routines` | List the Routines with their settings, state, and last result. A prompt longer than 300 characters is cut. `routineId` gives one Routine with its full prompt. | None |
| `odt_create_routine` | Create a Routine from a name, a prompt, and a schedule. The other settings have defaults. | Each call |
| `odt_update_routine` | Send only the settings that change, or only `state` to pause or resume. | Each call |
| `odt_delete_routine` | Delete a Routine and its history. | Each call |

- The three change tools accept only a direct call of a main session. Subagents cannot use them.
- `schedule` is one text: a cron expression with 5 fields, or a time such as `2030-01-31T22:00` for one run. A time zone can follow it, such as `0 9 * * 1 Asia/Tokyo`. There is no field for the time zone, because some models fill an empty field with `UTC`. The host turns a simple expression into the matching choice of the page, so `0 8 * * 1-5` shows as **On weekdays at 08:00**. The replies use the same text.
- The times in a reply have the offset of the time zone of the Routine.
- An empty text for `runner`, `role`, or the `routineId` of the list counts as omitted, because some models send one.
- Codex hides MCP tools until the model searches for them. `deferredToolReminder` names the Routine tools in a turn of a repository session when the message has the word Routine.
- The default model and runner are those of the calling session. The default time zone is that of its runner.
- Invalid input fails before the user sees a request.
- Measure each change of these tools with the [Routine evaluations](testing.md#routine-tool-evaluations).
- The input cannot name an OpenCode agent. An edit of the model in the same harness profile keeps the saved agent, and the review names it.

The runner asks the user with `RoutineApprovalGate`. OpenDucktor owns this request, so no permission mode of a harness approves it.

1. The runner sends the call to the server with `routine.toolPrepare`. The server checks it, adds the defaults, and returns a proposal and a review.
2. The gate adds a pending approval with `routineReview` to the live session. The only replies are `approve_once` and `reject`.
3. After the approval, the runner sends the proposal with `routine.toolCommit`. The server checks it again on current data and saves it.

The approval covers only what the request showed:

- The proposal of an edit has only the settings that change. An edit of another setting in the meantime stays.
- The transaction compares each setting that the request showed with its saved value. An edit compares the settings that it changes, and a resume compares all settings. When one of them changed, the server saves nothing, and the agent must ask again.

- The MCP bridge is the one check point. It runs a change only with an approval of the same session, tool, and input, and uses the approval once.
- A rejection, the end of the turn, or a session that is not live changes nothing. The error tells the agent what to do.
- A change call can wait for 7 days, `ODT_ROUTINE_APPROVAL_TIMEOUT_MS`. Every place that limits the call uses this value. See [Time limits of a Routine change](runtime-integration-guide.md#time-limits-of-a-routine-change).

## Tool listing

Keep tool descriptions short. Some runtimes send the full set of tool definitions to the model on each turn.

- Workflow prompts name the subagent and browser tools. The MCP schemas describe their inputs.
- `annotations.readOnlyHint: true` marks tools that change no repository files, task fields, workflow status, or task artifacts. A client can run them without an approval. This includes `odt_publish_html`, which stores only the rendered preview for the calling session, and `odt_list_sessions`, `odt_read_session`, and `odt_wait_session_reply`.
- A server that forbids `workspaceId` input hides `workspaceId` in the tool schemas. It sends no server instructions, because Codex repeats them in front of each tool description. Other servers send one sentence about `workspaceId`.
- The listed input and output schemas omit the `$schema` URL, UUID patterns, and size limits. The listed output schemas describe ISO 8601 timestamps without the date patterns. The server still checks the full input and host response schemas.
- `issueType` lists the fixed issue types. The `status` filter of `odt_search_tasks` lists the states other than `closed` in the host workflows, from the `odt_mcp_ready` reply. The host checks each value against the workflow of the task.

## Browser tools

The `odt_browser_*` tools let an agent use the browser tabs of its task or Workspace Session. Only sessions that OpenDucktor starts get them. These are Spec, Planner, Builder, QA, and Workspace Sessions on OpenCode, Codex, Claude, and Antigravity. [Browser tabs](browser-tabs.md#agent-tools) describes how the host runs them.

- `odt_browser_list`, `odt_browser_open`, `odt_browser_navigate`, and `odt_browser_close` manage tabs.
- `odt_browser_snapshot` reads the accessibility tree of a tab with element refs.
- `odt_browser_click`, `odt_browser_hover`, `odt_browser_type`, `odt_browser_press`, `odt_browser_select`, and `odt_browser_scroll` act on a tab.
- `odt_browser_set_viewport` sets the page size of a tab with `width` and an optional `height`, or clears it with `fitPanel: true`. New agent tabs start 1280 px wide. Without a height, the page takes the height of its panel in Electron, and the default height of 800 px in the web runner. It refuses an Electron popup window tab.
- `odt_browser_list`, `odt_browser_set_viewport`, and `odt_browser_screenshot` report the page size of each tab, for example `1280 wide, height follows the panel (612 px)`.
- `odt_browser_screenshot`, `odt_browser_console`, `odt_browser_wait`, and `odt_browser_dialog` read the page, wait for it, or answer a JS dialog.

The server lists a browser tool only when `ODT_ALLOWED_TOOLS` names it. A client without `ODT_ALLOWED_TOOLS` gets every other tool. Managed runtimes always set `ODT_ALLOWED_TOOLS`.

The runner finds the task or Workspace Session of a call from the runtime session that made it. The server verifies its saved owner. During a temporary outage, the runner uses the [verified browser owner](mcp-runtime-security.md#browser-tool-callers) for existing tabs. Tool input never selects it. The MCP server reads the calling session from the runtime.

The `mcpCaller` field of `RUNTIME_HOST_TRAITS_BY_KIND` names the source. The MCP server reads it for `ODT_RUNTIME_KIND` and needs no runtime-specific code.

| `ODT_RUNTIME_KIND` | Calling session |
|---|---|
| `opencode` | `_meta["ai.opencode/sessionID"]` of each `tools/call` request. One MCP connection serves all sessions of a directory. |
| `codex` | `_meta.threadId` of each `tools/call` request. Codex `core/src/mcp_tool_call.rs` adds it to every model tool call. |
| `claude` | The header `x-odt-runtime-session-id` in the MCP settings of the session. Claude sends no session ID with a call. |
| `antigravity` | The header `x-odt-runtime-caller-binding-id` in the MCP settings of the session. Antigravity connects before it returns the session ID, so the host gives each activation a binding ID and resolves it to the session that holds it. An unknown binding fails as an unmanaged caller. |

- A call without a calling session fails with an error that says that browser tools need a managed OpenDucktor session.
- The runner follows the live parent links of a subagent session to its root session.
- The root session must belong to a task or to an active Workspace Session of the call workspace, with the same runtime kind. Otherwise the call fails with `browser_unmanaged_caller`.

The bridge request body is the tool input plus `workspaceId` and `caller: { runtime, runtimeSessionId }`, or `caller: { runtime, callerBindingId }` for a runtime that names a caller binding. Browser calls wait up to 35 seconds for the host, which ends each call within 30 seconds. Session waits and subagent calls also have a 35-second bridge limit. The [Routine change tools](#routine-tools) wait for the user for up to 7 days. Other tools wait up to 10 seconds.

Browser tools have no MCP `outputSchema` or `structuredContent`. The result has text blocks and, for `odt_browser_screenshot`, an `image` block. A browser failure returns its message to the agent. `details.browserFailure.code` keeps the browser failure code.

## List workspaces

Call `odt_list_workspaces` when the process has no default workspace or when the client needs canonical workspace IDs. The tool takes no input. It returns the `workspaceId` and the `name` of each workspace. A folder path belongs to the checkout of a runner, so entries have none.

```json
{
  "workspaces": [
    {
      "workspaceId": "my-workspace",
      "workspaceName": "My Workspace",
      "abbreviation": "MW",
      "tileColor": null,
      "isActive": true
    }
  ]
}
```

## Task summary

`odt_create_task`, `odt_search_tasks`, and `odt_update_task` use this task summary:

```json
{
  "task": {
    "id": "repo-123",
    "title": "Implement MCP docs",
    "status": "ai_review",
    "priority": 2,
    "issueType": "task",
    "labels": ["docs", "mcp"],
    "createdAt": "<ISO 8601 timestamp>",
    "updatedAt": "<ISO 8601 timestamp>",
    "workflowArtifacts": {
      "spec": { "present": true },
      "plan": { "present": true },
      "qaReport": { "present": true, "verdict": "approved" }
    }
  }
}
```

`workflowArtifacts` lists every artifact that the task workflow declares, keyed by its code. Each entry has `present`. A present review also has its `verdict`. Public summaries omit `description`, `availableActions`, and `agentWorkflows`.

`odt_read_task` returns the same task fields, `description`, `workflowArtifacts`, and an `artifacts` metadata array. Call it first to read the task description and to find current workflow and free artifacts and the images that the description refers to. Read only the content and images needed for the task.

## Create a task

`odt_create_task` requires `title`, `issueType`, and `priority`.

- `issueType` is an issue type of the task workflow. The built-in workflow has `task`, `feature`, and `bug`, and the tool list names them as a hint.
- `priority` is an integer from 0 through 4.
- `description` and `labels` are optional.
- `workspaceId` is optional only when the process has a default workspace.

The result is `{ task }`.

## Read a task

`odt_read_task` requires `taskId`. It also requires `workspaceId` when the process has no default workspace. The result is `{ task }` with task fields, `description`, `workflowArtifacts`, and an `artifacts` array of all current workflow and free artifact metadata. Each entry has a stable `code`, display `name`, and `classification`. Free metadata also has `fileName`, `mediaType`, and `byteSize`. The result omits artifact content, old workflow revisions, description images, internal artifact IDs, and `workflowKind`.

## Update a task

`odt_update_task` changes task fields. It requires `taskId` and accepts only the fields to change:

- `title`
- `description`
- `priority`
- `labels`
- `issueType`

The input is a patch. An omitted field keeps its stored value. A null value fails. The tool never changes `status`, `targetBranch`, or artifacts.

Clearing uses typed values:

- An empty `description` clears the description.
- An empty `labels` array clears all labels.

`title` must not be empty. The tool trims `title` and `description`. `priority` is an integer from 0 through 4. Each label must contain a non-whitespace character. The store drops repeats and sorts labels before it saves them. `issueType` is an issue type of the task workflow. A task can change to another issue type of its workflow and keeps its status.

A call with no fields other than `taskId` and optional `workspaceId` succeeds and changes nothing. `updatedAt` changes only when a field value changes. Repeating stored values changes nothing.

A description that references an image the task does not own fails and writes nothing. The store quarantines images the new description no longer references.

Unknown fields fail. `workspaceId` is optional only when the process has a default workspace. The result is `{ task }` with the shared summary shape.

## Search tasks

`odt_search_tasks` returns active tasks. It does not return `closed` tasks.

Optional filters:

- `workspaceId`
- `priority`, exact match
- `issueType`, exact match
- `status`, exact active status
- `title`, case-insensitive substring
- `tags`, all tags must match
- `limit`, default 50 and maximum 100

`workspaceId` is optional only when the process has a default workspace.

```json
{
  "results": [{ "task": { "id": "repo-123", "title": "Implement MCP docs" } }],
  "limit": 50,
  "totalCount": 1,
  "hasMore": false
}
```

Each result has the full shared task summary.

## Read task images

`odt_read_task_assets` reads description images as MCP image blocks. It requires `taskId` and 1 through 50 unique asset UUIDs. It also requires `workspaceId` when the process has no default workspace.

Send one call when the raw images total at most 20 MiB. Split a larger set. The host checks every asset and the total size before it reads any file. It also checks workspace, task, `description` scope, media type, stored size, and request order. One bad ID fails the full call.

For each ID, the MCP response contains a short text block and an `image` block with base64 data and a checked MIME type. Supported types are PNG, JPEG, WebP, and GIF.

The tool has no MCP `outputSchema` or `structuredContent`. It does not return storage paths, runtime URLs, or registry rows.

## Read and manage task artifacts

Use two calls to read task content. First call `odt_read_task` for task fields, `workflowArtifacts`, and metadata for all current workflow and free artifacts. Then call `odt_read_task_artifacts` with a required `codes` array. The array must be nonempty and contain distinct codes from `task.artifacts`. The reader has no metadata-only mode.

For example, Planner can read the full spec in the second call:

```json
{ "taskId": "repo-123", "codes": ["spec"] }
```

The workflow codes `spec`, `plan`, and `qaReport` are reserved. Builder can request `["spec", "plan"]` in one call, or include a free-artifact code such as `design-preview`. All selected artifacts return their complete content in one request. Each free-artifact code is unique within its task and never changes. Free codes use lowercase letters and digits, with single hyphens between groups. They start with a letter and contain at most 128 characters. Display names can repeat, and a rename keeps the code. A free artifact named "Specification" remains free. Internal artifact IDs stay within the UI and store; the MCP tools do not accept or return them.

A missing code fails the call. Reads accept no byte offset, size, or continuation token. A response that exceeds the 10 MiB serialized MCP limit fails without returning content. Select fewer artifacts; if one artifact exceeds the limit, open it in the app.

The result contains an `artifacts` array in request order. Each entry has `artifact` metadata. Valid UTF-8 text appears in that entry's complete `content` string. The response has one JSON text block and the same object in `structuredContent`. Text reads preserve the BOM, line endings, and Unicode. Binary content uses an embedded blob resource whose URI identifies the artifact code and stored revision. Invalid UTF-8 returns the complete original bytes in a blob resource and a decoding error message. One failed artifact read fails the call.

PNG, JPEG, WebP, and GIF reads return the complete original bytes once as a native image block. Valid UTF-8 SVG source appears in `content` with the original `image/svg+xml` media type and an exact-byte blob resource. Invalid SVG text returns a decoding error and the complete original byte resource. Reads do not decode, resize, re-encode, or convert images.

All four workflow roles can create, rename, replace, and delete free artifacts. These actions never change task status or QA verdict. Workflow writes use the same setter and follow role and lifecycle rules. Closed tasks permit reads only.

| Tool | Fields after `taskId` | Result |
|---|---|---|
| `odt_set_task_artifact` | Required `code`; optional `name`, `fileName`, `mediaType`, `content`, `dataBase64`, `verdict`. | `{ artifact }` with saved metadata. |
| `odt_delete_task_artifact` | `code` | Deleted code and event cursor. |

For `spec`, `plan`, and `qaReport`, put the complete Markdown text directly in `content`. The format is fixed as `text/markdown`. Set also accepts the Markdown's UTF-8 bytes through `dataBase64`. It rejects `name`, `fileName`, and `mediaType`. A `qaReport` write also requires `verdict: "approved"` or `verdict: "rejected"`. Other codes reject `verdict`. Workflow saves keep the existing domain operations, provenance, and status transitions. Build completion uses `odt_apply_workflow_event` with `eventId: "build-completed"`.

```json
{
  "taskId": "repo-123",
  "code": "qaReport",
  "content": "# QA report\n\nThe change meets the requirements.",
  "verdict": "approved"
}
```

For a free code that does not exist, Set creates an artifact and requires `name`, `fileName`, `mediaType`, and one content field. The caller chooses its code. If the code exists, Set changes its content, renames it with `name`, or does both. A rename needs no file fields or current bytes. A content update requires `fileName`, `mediaType`, and either `content` or `dataBase64`; omitting `name` keeps the current display name. `mediaType` selects the format, such as `text/markdown`, `text/html`, or `image/png`. A combined rename and content update commits once, with one revision and one event. A request must rename the artifact or supply content. File fields alone fail. Delete requires an existing free-artifact code and rejects workflow codes.

Use a plain string in `content` for text or padded base64 in `dataBase64` for exact file bytes. Send only one content field. Omit both fields for a free-artifact rename. The decoded limit is 10 MiB. Reject invalid Unicode text or base64; no replacement characters or silent truncation are permitted. Replacement keeps the identity and retains the last saved name and content if the request fails.

Set returns `{ artifact }` with the saved artifact's public metadata, including its classification, code, name, media type, revision, and update time. It does not copy the content into the response.

Artifact ownership checks require the requested workspace and task. Managed artifact writes also require the native caller's root session, lock task agents to their own task, and enforce the role for workflow codes. The removed specialized workflow writers have no aliases.

The MCP bridge uses version 6. Version 5 replaced `odt_get_workspaces` with `odt_list_workspaces`, whose entries have no folder fields. Version 6 removes `description` from public task summaries; call `odt_read_task` to read the description. Update incompatible clients and hosts together. The removed `odt_read_task_documents`, `odt_build_blocked`, `odt_build_resumed`, and `odt_build_completed` tools have no alias. Custom prompt overrides remain user-owned and must use the new tool names.

The cap of one MCP message is 64 MiB to accept escaped text within the decoded limit. The adapter sends content as base64 to the host. Set bridge requests have a 16 MiB envelope; other requests keep their 1 MiB limit. Each artifact response stays below 10 MiB of serialized JSON-RPC bytes, including all requested artifacts, without truncating original content. If a response exceeds the limit, request fewer artifacts or open a single oversized artifact in the app.

## Send a workflow event

`odt_apply_workflow_event` requires `taskId` and `eventId`. `note` is optional unless the event requires it. It also requires `workspaceId` when the process has no default workspace.

```json
{ "taskId": "repo-123", "eventId": "build-blocked", "note": "The API contract needs a product decision." }
```

A workflow declares the events that agents can send. Each event names the roles that can send it, a description, and if it requires a note. The system prompt of a role lists its events. An agent event has no host effects, so it only changes the task state. The built-in workflow lets the Builder role send `build-blocked`, `build-resumed`, and `build-completed`. `build-blocked` requires a note.

The host checks each call:

- The event must be an agent event of the task workflow. Otherwise the call fails with `TASK_POLICY_ERROR`.
- A managed task session can send only the events of its role, and only for its own task.
- An external client or a repository session can send every agent event.
- A required note must be present.
- The workflow guards of the event apply. A denial fails with `TASK_TRANSITION_NOT_ALLOWED`.

The host commits the event through the same workflow event commit as the other events, so a local merge that waits for its publication blocks it. The host does not store the note. The result is `{ task, eventId, note? }` and echoes the note.

## Ownership

- `packages/mcp-server` owns request and response checks, image-block conversion, and the calling session of browser tools.
- `packages/openducktor-mcp` owns the stdio process of external clients and its packaging.
- The bridge serves the MCP servers of agent sessions on `/mcp`. [MCP runtime security](mcp-runtime-security.md#mcp-endpoint-of-agent-sessions) describes the endpoint. A header `x-odt-<name>` carries each variable `ODT_<NAME>` of a server.
- The workflows package defines workflow rules. The server applies them and owns SQLite readiness, task and artifact reads and writes, recovery, and the saved owners of tool callers.
- The runner owns the bridge, its token and discovery file, the caller chains, the browser tools, and `odt_publish_html`.
- The bridge mirrors MCP tool names so all MCP clients use one execution path.
- The host bridge sends task images as a checked base64 DTO. Only the MCP adapter converts it to image blocks.
