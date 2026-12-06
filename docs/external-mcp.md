# External MCP

`@openducktor/mcp` exposes the `openducktor` MCP server outside the desktop app. It validates MCP calls and sends them to the OpenDucktor host. It never reads SQLite directly.

The host owns task-store readiness, task rules, and artifact writes. Desktop-managed and external MCP clients use the same host bridge.

## Configure a client

Set a default workspace when one client will use one workspace:

```json
{
  "mcpServers": {
    "openducktor": {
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
    "openducktor": {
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

The host starts the bridge and writes the discovery file during host startup. If this fails, the host logs the cause and continues to start runtimes. The host publishes each bridge state (`starting`, `ready`, or `failed`) on `openducktor://runtime-changed`, and Diagnostics shows it with the cause of a failure. Operations that need the bridge fail with the same cause. The host does not try to start the bridge again. Fix the cause, then restart OpenDucktor.

Production discovery reads `runtime/mcp-bridge.json`. Development discovery requires both `OPENDUCKTOR_CHANNEL=dev` and `OPENDUCKTOR_DEV_INSTANCE`, then reads `runtime/dev-instances/<instanceId>/mcp-bridge.json`.

An empty or unknown channel fails. The MCP process does not try another channel. OpenDucktor-managed runtime sessions get `ODT_HOST_URL` and `ODT_HOST_TOKEN` and do not use discovery files.

A managed session gets its `ODT_WORKSPACE_ID` from the server configuration of that session or directory, not from the shared runtime process. The [runtime integration guide](runtime-integration-guide.md#workspace-binding-of-openducktor-tools) describes the binding for each runtime.

Connect a client to a development server with:

```sh
OPENDUCKTOR_CHANNEL=dev OPENDUCKTOR_DEV_INSTANCE=<instance-id> bunx @openducktor/mcp@latest
```

## Startup

1. Read the default workspace from `--workspace-id` or `ODT_WORKSPACE_ID`.
2. Use an explicit host URL and token when present. Otherwise, read the selected discovery file.
3. Check the host bridge.
4. Call authenticated `odt_mcp_ready`. The reply gives the bridge version, the tool names, and the states other than `closed` in the host workflows.
5. When a default workspace exists, call `odt_get_workspaces` at the same time and require both calls to succeed.
6. Check that every required ODT tool is present.
7. Start MCP stdio only after all checks pass.

`/health` is an unauthenticated diagnostic route. MCP startup does not use it.

The process does not choose an active or first workspace. A tool uses its `workspaceId` first, then the startup default. If neither exists, the call fails.

## Tool access

Public tools:

- `odt_get_workspaces`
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

`odt_publish_html` publishes a titled HTML preview in the calling session from inline `html` or a local `.html` file `path`. The host validates the HTML, inlines referenced local images, and stores the preview as a workspace-scoped file under the OpenDucktor config directory. Only sessions that OpenDucktor starts get it. [HTML previews](html-previews.md) describes the viewer and its isolation rules.

Task-bound sessions with the Spec Agent, Planner Agent, Builder Agent, or QA Agent role do not get `odt_get_workspaces`. They can read any task in their startup workspace with `odt_search_tasks`, `odt_read_task`, `odt_read_task_artifacts`, and `odt_read_task_assets`. They can also create or update tasks in their startup workspace with `odt_create_task` and `odt_update_task`. They omit `workspaceId` on every call.

`odt_set_task_artifact` saves both workflow and free artifacts. Managed workflow sessions can write only the workflow codes assigned to their root role:

| Role | Workflow codes |
|---|---|
| Spec | `spec` |
| Planner | `plan` |
| Builder | `spec`, `plan` |
| QA | `qaReport` |

Every role can write free artifacts. The host resolves the native caller to its root session before checking workflow codes. Repository sessions and external clients have no workflow role restriction. See [artifact actions](task-workflow-actions.md#artifact-actions) for revision and approval rules.

`odt_apply_workflow_event` sends a workflow event that the task workflow declares for agents. [Send a workflow event](#send-a-workflow-event) describes it.

`odt_set_task_artifact`, `odt_delete_task_artifact`, and `odt_apply_workflow_event` send the native caller of a managed session to the host. The host resolves the caller to its root session. A task session can run these tools only on its own task.

The built-in `Workflow designer` role gets a second server, `openducktor_workflows`, with the workflow authoring tools. Only its sessions get it. [Workflows MCP server](workflows-mcp.md) describes it.

External clients do not get the `odt_browser_*` tools or `odt_publish_html`. [Browser tools](#browser-tools) describes the browser tools.

## Tool listing

The tool list keeps tool descriptions short, because runtimes send the whole list to the model.

- `annotations.readOnlyHint: true` marks tools that change no repository files, task fields, workflow status, or task artifacts. A client can run them without an approval. This includes `odt_publish_html`, which stores only the rendered preview for the calling session.
- A server that forbids `workspaceId` input hides `workspaceId` in the tool schemas. It sends no server instructions, because Codex repeats them in front of each tool description. Other servers send one sentence about `workspaceId`.
- The listed input and output schemas omit the `$schema` URL, UUID patterns, and size limits. The server still checks each input with the full schema.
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

The host finds the task or Workspace Session of a call from the runtime session that made it. Tool input never selects it. The MCP server reads the calling session from the runtime.

The `mcpCaller` field of `RUNTIME_HOST_TRAITS_BY_KIND` names the source. The MCP server reads it for `ODT_RUNTIME_KIND` and needs no runtime-specific code.

| `ODT_RUNTIME_KIND` | Calling session |
|---|---|
| `opencode` | `_meta["ai.opencode/sessionID"]` of each `tools/call` request. One MCP process serves all sessions of a directory. |
| `codex` | `_meta.threadId` of each `tools/call` request. Codex `core/src/mcp_tool_call.rs` adds it to every model tool call. |
| `claude` | `ODT_RUNTIME_SESSION_ID` of the MCP process. Claude starts one MCP process for each session and sends no session ID with a call. |
| `antigravity` | `ODT_RUNTIME_CALLER_BINDING_ID` of the MCP process. Antigravity starts one MCP process for each session activation before it returns the session ID, so the host gives the process a binding ID and resolves it to the session that holds it. An unknown binding fails as an unmanaged caller. |

- Antigravity sessions name their managed server `openducktor_session`, so a global server named `openducktor` in the user's Antigravity settings never collides with it.
- A call without a calling session fails with an error that says that browser tools need a managed OpenDucktor session.
- The host follows the live parent links of a subagent session to its root session.
- The root session must belong to a task or to an active Workspace Session of the call workspace, with the same runtime kind. Otherwise the call fails with `browser_unmanaged_caller`.

The bridge request body is the tool input plus `workspaceId` and `caller: { runtime, runtimeSessionId }`, or `caller: { runtime, callerBindingId }` for a runtime that names a caller binding. Browser calls wait up to 35 seconds for the host, which ends each call within 30 seconds. Other tools wait up to 10 seconds.

Browser tools have no MCP `outputSchema` or `structuredContent`. The result has text blocks and, for `odt_browser_screenshot`, an `image` block. A browser failure returns its message to the agent. `details.browserFailure.code` keeps the browser failure code.

## List workspaces

Call `odt_get_workspaces` when the process has no default workspace or when the client needs canonical workspace IDs. The tool takes no input.

```json
{
  "workspaces": [
    {
      "workspaceId": "my-workspace",
      "workspaceName": "My Workspace",
      "repoPath": "/Users/maxsky5/code/my-repo",
      "isActive": true,
      "hasConfig": true,
      "configuredWorktreeBasePath": null,
      "defaultWorktreeBasePath": null,
      "effectiveWorktreeBasePath": null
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
    "description": "Document the external MCP tools.",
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

`workflowArtifacts` lists every artifact that the task workflow declares, keyed by its code. Each entry has `present`. A present review also has its `verdict`. Public summaries omit `availableActions` and `agentWorkflows`.

`odt_read_task` returns the same task fields and `workflowArtifacts`, with an `artifacts` metadata array. Call it first to find current workflow and free artifacts and the images that the description refers to. Read only the content and images needed for the task.

## Create a task

`odt_create_task` requires `title`, `issueType`, and `priority`.

- `issueType` is an issue type of the task workflow. The built-in workflow has `task`, `feature`, and `bug`, and the tool list names them as a hint.
- `priority` is an integer from 0 through 4.
- `description` and `labels` are optional.
- `workspaceId` is optional only when the process has a default workspace.

The result is `{ task }`.

## Read a task

`odt_read_task` requires `taskId`. It also requires `workspaceId` when the process has no default workspace. The result is `{ task }` with task fields, `workflowArtifacts`, and an `artifacts` array of all current workflow and free artifact metadata. Each entry has a stable `code`, display `name`, and `classification`. Free metadata also has `fileName`, `mediaType`, and `byteSize`. The result omits content, old workflow revisions, description images, internal artifact IDs, and `workflowKind`.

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

The MCP bridge uses version 4. Update incompatible clients and hosts together. The removed `odt_read_task_documents`, `odt_build_blocked`, `odt_build_resumed`, and `odt_build_completed` tools have no alias. Custom prompt overrides remain user-owned and must use the new tool names.

The MCP stdio input cap is 64 MiB to accept escaped text within the decoded limit. The adapter sends content as base64 to the host. Set bridge requests have a 16 MiB envelope; other requests keep their 1 MiB limit. Each artifact response stays below 10 MiB of serialized JSON-RPC bytes, including all requested artifacts, without truncating original content. If a response exceeds the limit, request fewer artifacts or open a single oversized artifact in the app.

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

- `packages/openducktor-mcp` owns MCP transport, request and response checks, image-block conversion, the calling session of browser tools, and packaging.
- The workflows package defines workflow rules. The host applies them and owns SQLite readiness, task and artifact reads and writes, recovery, and browser tool call ownership.
- The bridge mirrors MCP tool names so all MCP clients use one execution path.
- The host bridge sends task images as a checked base64 DTO. Only the MCP adapter converts it to image blocks.
