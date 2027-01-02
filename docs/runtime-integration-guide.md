# Runtime integration guide

Read this guide before you add a runtime or change runtime capabilities, sessions, history, approvals, prompts, or catalogs.

| Runtime | Route | Native form |
|---|---|---|
| OpenCode, `opencode` | `local_http` | Host-managed V2 standalone process |
| Codex, `codex` | `stdio` | Host-managed app server |
| Claude, `claude` | `host_service` | Host-managed SDK service |
| Antigravity, `antigravity` | `stdio` | Host-managed `agy acp` process. See [ADR 0014](adr/0014-run-antigravity-as-an-acp-workflow-runtime.md) |

Each adapter keeps its native protocol inside the adapter and exposes OpenDucktor contracts outside it.

## Runtime model

| Concept | Meaning | Lifetime |
|---|---|---|
| `RuntimeDescriptor` | Static identity, policy, and capabilities for one runtime kind | App |
| `RuntimeProfile` | Named host launch configuration for one runtime kind (executable, login folder, environment variables, launch arguments) | Durable |
| `RuntimeInstanceSummary` | One running shared runtime of a runtime profile | Runtime process |
| `RuntimeRoute` | Address of a running runtime | Runtime process |
| Runtime connection | Native client input built from a resolved route | One operation |
| `AgentSessionRecord` | Durable data used to reopen a session, including its runtime profile ID | Durable |
| Live-session adapter | Normalized state for running sessions | Runtime process |

`RuntimeDescriptor` contains `kind`, `label`, `description`, `readOnlyRoleBlockedTools`, `workflowToolAliasesByCanonical`, `capabilities`, `capabilityLimits`, and `updateAction`. `updateAction` is one sentence that tells the user how to update the runtime, for example "Run `opencode upgrade`.". Shared code reads the descriptor instead of testing the runtime kind.

`RuntimeInstanceSummary` contains the runtime kind, runtime profile ID, runtime ID, route, start time, and descriptor. It contains no repository or working directory, because one instance serves every workspace. Keep it at registry and adapter boundaries. A replacement instance receives a new runtime ID.

`RuntimeRoute` can be `local_http`, `stdio`, or `host_service`. A `local_http` route must use the loopback host `localhost`, `127.0.0.1`, or `::1`. Never persist a route. A host service can resolve inside its host adapter without a new public transport type.

The host keeps OpenCode V2 authentication in its private runtime connection. A public `local_http` route supplies the endpoint only. An adapter must resolve the owned connection before it calls OpenCode.

`AgentSessionRecord` stores the external session ID, role, start time, optional `lastActivityAt`, runtime kind, runtime profile ID, working directory, and selected model. It does not store an endpoint, route, transport, pending request, event buffer, or native reply ID.

The live-session adapter owns the normalized snapshot, transcript, current context use, pending approvals and questions, child links, and native reply IDs. Keep this state out of SQLite and renderer caches.

Every session operation uses the stored runtime kind, runtime profile ID, workspace repository, and working directory. If the shared runtime of that profile is not ready, or if the profile was removed, fail the operation with the profile name, state, and next action. Do not use another runtime profile, another runtime kind, or the repository default runtime as a fallback.

## Shared runtime

One host runs at most one runtime of each enabled runtime profile. Every runtime kind has one built-in default profile whose ID equals the runtime kind, and users can add named profiles on the host. All workspaces and task worktrees share each profile's running instance. The host starts enabled profiles at host startup, and restarts, replaces, or stops each profile independently. An adapter or the frontend never starts or stops a runtime. A model picker lists only enabled profiles. It falls back to the available runtime kinds only when the host reports no profiles.

Each runtime profile selects an executable path, an optional login folder (Claude `CLAUDE_CONFIG_DIR` or Codex `CODEX_HOME`), ordinary and secret environment variables, and ordered launch arguments (OpenCode, Codex, and Claude). Antigravity accepts no custom launch arguments. Secret environment values stay write-only in the OS secure store with no plain-file fallback, never return in host data, events, or errors, and are scrubbed from runtime output and logs. Validation blocks host-managed environment variables (such as `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `OPENCODE_SERVER_PASSWORD`, and `ODT_*`), protocol flags, and permission-bypass flags so host-owned MCP wiring and role permissions stay intact.

A new runtime kind plugs in through one `RuntimeDriver` from `@openducktor/runtime-orchestration` ([ADR 0010](adr/0010-own-runtime-orchestration-in-a-platform-independent-package.md)). Add the driver in `packages/host/src/adapters/runtimes/runtime-drivers.ts`. The orchestrator keys slots by runtime profile ID and does not change.

| Driver part | Rule |
|---|---|
| `start` | Start one process or service for all workspaces. Start it in the user home directory, and put no workspace ID or repository in its configuration. Call `ownCleanup` as soon as the first resource exists, and do not clean up a failed start yourself. Fail with the cause and next action. Do not retry or start another executable. |
| `onRuntimeExit` | Report a process exit or a fatal transport failure after the start. |
| `onRuntimeCleanupFailed` | Report a cleanup failure after a reported exit. |
| `stop` on the handle | Stop the resource and release every live session of it, in all workspaces. Settle each transcript and reject pending input. Saved session records and native history stay available. |
| `probeVersion` | Read the executable version. A missing version does not fail a start. |
| `validateExecutable` | Check an executable before a settings change stops or starts a runtime. |
| `stopSession`, `probeSession` | Act on the exact session. |

Each session operation sends the directory of its session to the shared runtime. Do not depend on the directory of one workspace.

Codex can report the real path of a session directory, such as `/private/tmp` for a session saved under `/tmp`. When the paths differ, the host compares their real paths through the filesystem port. A path that does not resolve fails with its cause, and a different directory fails. Session ID and ownership checks stay exact, and live session references keep the saved directory.

### Workspace binding of OpenDucktor tools

A shared process must not give every workspace the same workspace ID. Bind the managed OpenDucktor MCP server to the workspace of each session, and keep `ODT_FORBID_WORKSPACE_ID_INPUT=true`. `toManagedMcpHttpServer` in `packages/core` turns these variables into the URL and the headers of the server. [MCP runtime security](mcp-runtime-security.md#mcp-endpoint-of-agent-sessions) has the rules for the token and for proxies. A failed binding fails the operation that needs it, with its cause.

| Runtime | Binding |
|---|---|
| OpenCode | Before a session uses workflow tools, `mcp.add` of a remote server for the session directory and its workspace. A directory keeps one binding, and a conflicting workspace fails the operation. |
| Codex | Each `thread/start`, `thread/resume`, and `thread/fork` request sends `mcp_servers.openducktor.*` overrides with the URL and the headers for the session workspace. |
| Claude | Each session resolves the bridge from its own repository. |
| Antigravity | Each `session/new`, `session/fork`, and `session/load` request sends an HTTP MCP server named `openducktor` for the session workspace. `ODT_ALLOWED_TOOLS` holds the tools of the session role, or all managed tools for a Workspace Session. `_meta.antigravity.eagerMcpServers` names each server of the request. Since Antigravity 1.5.26, the model otherwise reaches these tools only through `call_mcp_tool`. |

### Calling session of browser tools

The managed OpenDucktor MCP server gets `ODT_RUNTIME_KIND`. Browser tools read the runtime session that made each call from the native runtime, never from tool input. [External MCP](external-mcp.md#browser-tools) lists the source of the calling session for each runtime and describes the owner rules.

A runtime with the `mcpCaller.source` host trait `process_binding` connects the MCP server of a session before the session has an ID. Its adapter gives each activation a new caller binding ID in `ODT_RUNTIME_CALLER_BINDING_ID` and implements `resolveCallerBinding`. The MCP server sends the binding, and the host asks the live adapters of that runtime kind for the session that holds it. The binding lives in memory until the session release, the next activation, or the runtime stop.

Give each new, resumed, or forked Claude session its ID before the query starts. A subagent session calls with its own ID, and the host follows its live parent links to the root session. Keep `parentExternalSessionId` in the live snapshot of each child session.

### Workflow designer server

A Workflow designer session gets a second managed server, `openducktor_workflows`. The host marks the session scope with `builtinRole: "builtin:workflow-designer"`. [Workflows MCP server](workflows-mcp.md) describes the server and its tools.

Each adapter must:

- Attach the server only to a marked session, with the variables of `toWorkflowsMcpEnvironment`.
- Admit the session only after the server connects. Otherwise fail with an error that names the server.
- Run the read and draft tools without a prompt.
- Ask the user for each call of an approval tool, with Approve once and Reject only. No OpenDucktor setting approves these calls.
- Send the current built-in prompt on start, resume, fork, and each turn.

| Runtime | Attachment | Approval tools |
|---|---|---|
| Claude | An HTTP server in `buildClaudeMcpServers`. | `permissions.ask` rules, and `setMcpPermissionModeOverride("openducktor_workflows", "default")` so that `auto` and `bypassPermissions` still ask. `dontAsk` and `denyInsteadOfPrompting` deny them. |
| Codex | Per-thread `mcp_servers.openducktor_workflows.*` overrides with `required = true`. | `approval_mode = "prompt"`. The thread runs with approval policy `on-request` and reviewer `user`. A thread that reports other values, or a model that a managed `auto_review.required_on_models` lists, fails. |
| OpenCode | `mcp.add` for the session directory. Mandatory permission rules deny the tools in every other session of the directory. Needs OpenCode 2.0.30 or later. | `ask` rules. A saved grant or a plugin can settle `ask` without a prompt, so the host records each Approve once reply, and the bridge runs a call only with a matching approval. |
| Antigravity | A second HTTP server in `session/new` and `session/load`, with the caller binding of `openducktor`. The start waits for `odt_workflows_mcp_connected`. | The adapter never approves them, also in `bypass-permissions`. A native `always-proceed` or `mcp(...)` allow rule skips the prompt. |

### Time limits of a Routine change

A [Routine change tool](external-mcp.md#routine-tools) waits until the user answers. Each harness limits the call at a different place, so set its limit to `ODT_ROUTINE_APPROVAL_TIMEOUT_MS`.

| Runtime | Where the call waits | Limit |
|---|---|---|
| Claude | A `PreToolUse` hook of the change tools. Claude moves an MCP call of more than two minutes to the background, and hooks also run in `bypassPermissions`. | The `timeout` of the hook matcher, in seconds. |
| Codex | The MCP call. | `tool_timeout_sec` of the `openducktor` server. |
| OpenCode | The MCP call. | `timeout.execution` in `mcp.add`. |
| Antigravity | The native permission request. The adapter answers it after the user replied in OpenDucktor. | None |

- Codex runs MCP calls in a script and gives a running script back to the model after about 30 seconds. The model can then end its turn before the user answers. The adapter sends `thread/increment_elicitation` while a request is open, and `thread/decrement_elicitation` after it. Codex holds the result of the script between them. Another adapter with this behavior implements `holdToolResults`.
- The limits of Codex and OpenCode apply to the whole server. The bridge ends the other tools after at most 35 seconds.
- When a harness sends the call without this step, the MCP bridge asks the user. Antigravity skips its permission request in `always-proceed` and can then end the call before the user answers. Nothing changes in that case.

## Model availability

The server keeps the [model choices](host-database.md#model-settings) for all runners, with exceptions per runner. Apply the choices of the runner to each profile of the runtime at the preview and live catalog boundaries. Keep the native catalog intact. Return enabled models in `models`. Use `disabledEntries` to edit the list and show the current model in a saved conversation. The `position` of each entry keeps its place in the native list, so a model that is on again returns to that place. Return excluded IDs that have no catalog entry in `unlistedDisabledModels`. Require an explicit replacement for a disabled selection, even if a different model lists that ID as an alias. A changed choice updates the cached catalogs of the clients.

Check the saved choices again when starting a session, forking, switching models, or changing the harness. Only a continuation on the bound model can keep a disabled choice. A profile change or a new ID needs a fresh check.

## Delegated sessions

The server supplies a delegation ID and a verified parent reference for a fresh activation. The runner starts an ordinary session on the selected runtime profile and returns the binding with the start result. Keep the activation and its policy separate from the public session scope.

- Register an imported chat only after its native attachment succeeds. For Codex, check the read-only status that the thread reported at start, resume or fork. A custom permission profile does not prevent delegation.
- Keep the parent's OpenDucktor role, read-only status and tool limits at every depth. Apply these limits to the current session on resume. For a handoff, check that the source owns the same subagent and save the new binding with the handoff.
- Use the selected application's own file, command, network and approval settings. Do not copy or translate another session's native policies. A binding records the target settings. Older bindings can contain snapshots of other runtimes.
- Apply the OpenDucktor tool list independently of the application's approval mode. Remove browser tools and `odt_publish_html` for read-only sessions and sessions with network restrictions. A child cannot grant permanent access.
- For a read-only child, prevent command escalation in Codex. Limit Claude to inspection tools, questions and the permitted OpenDucktor tools. Apply the OpenCode role limits in its mandatory session rules. Check Antigravity requests in its default mode.
- Keep the activation while a runtime interrupts only the turn. Clear it on session removal, release, or runtime teardown. Use `stopReleasesSession` in the host traits to distinguish these Stop behaviors. Before continuing an interrupted workflow turn, require the role policy for that session.
- Use the dedicated child instructions and literal prompt. Do not copy the parent transcript. Never convert a command, skill, or file name in that text into an invocation.
- Set `verbatimPrompts` for a Claude child. For a Codex child, separate the `$` from the skill name across native text items. Codex scans each text item even when the skill catalog is hidden. Join the text for the echo and history.
- Send the admitted message ID in `clientUserMessageId` for Codex child turns, steers and result notices. Read `clientId` on replay so each message still matches its saved turn and text fingerprint.
- A draft keeps the four model identifiers. The composer adds the catalog efforts of the selected profile to the `model:` reference in the outgoing prompt. Use the [subagent tool contract](external-mcp.md#subagent-tools) for delegation. Keep the receiving session's selection. Map the MCP field `effort` to the runtime selection field `variant`.
- Claude sets its system prompt at launch. For repository chats, the `UserPromptSubmit` hook adds the shared guidance once to each prompt with model references. Workflow sessions and OpenDucktor children already have the guidance in their system prompts.
- Codex can defer the MCP definitions. Use the [shared guidance](../packages/contracts/src/delegation-guidance.ts) to check the session scope and model references in the user message. For an ordinary repository turn without model references, use one stable `openducktor-delegation` context entry to name the search and launch tools. Keep it separate from role instructions and the one-time resume note.
- When OpenCode groups launches in `execute`, confirm each wait separately. The completed script must record the launch request as complete in `metadata.toolCalls` and return the full result for that run. A script can discard a result even when the call succeeds.
- Carry `resolvedQuestionRequestIds: []` on delegated prompts and automatic notices, including steers. Only an explicit reply can resolve a request.
- Publish `reportedModelId` only when the provider identifies the model that generated the response. A requested or selected model is insufficient evidence.
- Keep results pending during blocking input, a queue pause, or an active turn without safe steering. Only guarded Codex steering and OpenCode inbox steering can take automatic input during a turn. Never interrupt a tool to deliver a result.

See [OpenDucktor subagents](architecture-overview.md#delegate-work-to-an-openducktor-subagent) for ownership and result delivery.

## Ownership

| Owner | Owns | Does not own |
|---|---|---|
| Shared contracts | Descriptors, routes, session identity, prompt parts, events, snapshots, and history items | SDK types and native parsing |
| Native adapter | Client setup, native config, requests, events, history, catalogs, input, errors, and cleanup | Shared orchestration and renderer state |
| Live-session adapter | Ordered controls and events, live snapshots, context, pending input, and child sessions | A second native protocol |
| Host | Runtime lifecycle, route registration, service wiring, commands, and lifecycle guards | Guessed routes |
| Frontend | Capability-based UI, normalized transcript, queries, and operation errors | Native payloads |

Put shared data in `packages/contracts` only when it is an OpenDucktor concept. Keep SDK options and protocol details in the native adapter.

Create and subscribe the live-session adapter before the runtime can send events. Use TanStack Query for stable frontend reads such as history and catalogs. Keep live transcript state in the live-session store.

OpenCode creation, fork, and reattach prepare a conversation without starting agent work. Keep control summaries in sync with the known turn state. Prompt submission reports running activity while OpenCode starts the turn. Native turn events then confirm running or idle activity. Registration must not emit a synthetic `session_started` activity event.

Restoring an idle Claude session must not publish new activity. Publish startup activity for a new session, a fork, or an interrupted turn that the runtime continues.

Provide an `AgentRuntimeQueryAdapterPort` with each live-session adapter. Reuse the native controller that owns its session state. Route frontend reads through `HostClient`. Check that queries do not resume sessions or change live state. Test reads during live updates and runtime replacement.

Each read of `AgentRuntimeQueryService` is one `runtimeQuery.*` runner operation. The runner holds the worktree read guard through the directory check, the scope check, the native read, and the final runtime check. The server sends the session records of the task and its handoff checks with the request, so the runner checks the scope before the native read. Workspace session import holds the guard while it inspects and saves the selected source. A new workspace session in a new worktree holds the read guard of its directory until it saves the record. A new workspace session in an existing worktree holds the write guard, so it waits until a new worktree at that path finishes its setup or its rollback. A workspace session file request holds the guard of the session directory through its checks and file I/O. Native query and import inspection methods must not take the same guard again. OpenCode reads and verifies native session metadata under these host guards. OpenCode control and live reads use their own directory guard.

The host saves `lastActivityAt` in task and workspace session records as epoch milliseconds. The session list reads that field through its existing record queries. Older task records use `startedAt`; older workspace records use `createdAt`. Never read native metadata or load a transcript to get a navigation date.

`session-fact-producer.ts` reports dates from the ordered live stream at message and turn boundaries, and the server saves them from the runner journal. New pending input uses the host clock because request snapshots have no event timestamp. Child activity updates its saved root. Saves use the full session identity and never move the date backwards. Task activity saves do not change the task's edit time. Committed records reach the frontend through the existing live channel.

Restore baselines, repeated status reports, title and model edits, streamed text, and idle connection cleanup do not change activity dates. Claude writes native bookkeeping records on restore and shutdown; do not use those records as activity. A context usage read must not persist a resumed Claude session.

Before you map a feature, inspect official SDK types, protocol docs, or runtime source. Check startup, config, auth, models, sessions, activity, history, tools, approvals, questions, context, catalogs, and optional features. Keep a capability off when the public runtime contract lacks the needed data.

Native runtimes own conversion of their stored sessions. Read public migration status and keep saved session IDs and associations while conversion blocks access. Ask the user to complete the native migration flow before retrying. Do not convert private storage, remap IDs, or create replacement conversations.

## Capability contract

Each enabled `RuntimeDescriptor.capabilities` field needs a working adapter path and matching UI.

### Provisioning and workflow

| Field | Meaning |
|---|---|
| `provisioningMode` | `host_managed` or `external` |
| `workflow.supportsOdtWorkflowTools` | Can run canonical ODT tools |
| `workflow.supportedScopes` | Can run `workspace`, `task`, or `build` sessions |

### Session lifecycle

| Field | Meaning |
|---|---|
| `sessionLifecycle.supportedStartModes` | Supports `fresh`, `reuse`, or `fork` |
| `sessionLifecycle.supportsSessionFork` | Can fork a session |
| `sessionLifecycle.forkTargets` | Can fork at `session`, `message`, or `item` |
| `sessionLifecycle.supportsListLiveSessions` | Can return live state for sessions that OpenDucktor registered |
| `sessionLifecycle.supportsPendingInputSnapshots` | Can keep unresolved input in snapshots |
| `sessionLifecycle.supportsInterruptedTurnResume` | Can continue an unfinished turn with no user message |
| `sessionLifecycle.supportsUsageLimitAutoResume` | The turn error carries a structured reset time of a usage limit, and history keeps it. Requires `supportsInterruptedTurnResume`. |

Set `usageLimit.resetsAtEpochMs` on a `turn_error` only from a structured reset time. Do not parse it from error text. A runtime that sets `supportsUsageLimitAutoResume` implements `createUsageLimitStopReader` and `readUsageLimitRecovery` on its query adapter. Each rebuild creates one reader, so its reads can share a listing of the saved sessions. The stop ID is the same as the live `turn_error.messageId`. Other runtimes fail each stop read and recovery read with `unsupported_operation`.

Expose a transient `forkPoint: { messageId }` in live events and history only after the final assistant reply's turn completes. Fork through that exact reply into a distinct idle child. Preserve the source and copy no pending inputs or queued messages. Honor separate source and destination directories. Fail if the runtime cannot meet this contract.

#### Native fork points

The selected profile determines fork support. Side chats use the end of the last completed turn when the runtime can fork there. A bounded copy includes eligible tool results after the last text reply and before the next turn. During the first turn, a native snapshot must include the accepted prompt and leave the child idle. When the source has no usable point, choose bounded context transfer before creation. A failed fork ends the attempt.

| Runtime | Completed reply | Running source without an exact turn boundary |
|---|---|---|
| Codex | Use `thread/fork` with `lastTurnId`. | Defer goal continuation and check that only the child ended its unfinished turn. |
| OpenCode | Use the end of the session or the point before the next user message. | OpenCode copies settled history. Check the admitted input and child activity. |
| Claude Code | Fork the saved chain through the inclusive reply UUID. | Require the saved user UUID and a chain with no unanswered tool calls. |
| Antigravity | Use the idle end or a cursor with `capabilities.fork` at the exact reply. | Use a bounded copy for side chats. Hide whole-session forks until the turn ends. |

The Antigravity starter reads `sessionCapabilities.fork` from ACP `initialize`. Only a ready profile with `antigravitySessionFork: true` offers forks. An older host that omits the field offers none. The client advertises `session.cursors`. The adapter maps cursor anchors to history entries and keeps cursor IDs private. When a tool call ends the turn, a side chat needs a forkable cursor after that call. An ordinary reply fork still stops at the selected reply. A cursor capability update can remove a target.

Send `session/fork` with the source ID, destination directory, managed MCP servers and role instructions. Omit `cursorId` for the whole session. Antigravity does not replay the fork, so load the distinct child with its own caller binding and apply its mode and model before publication.

### Session speed

Set `speed.support` to `model` when the adapter can apply a speed level. Otherwise set it to `none`.

List each level above standard speed in `AgentModelDescriptor.speedLevels`, with a stable ID and a label. A model without levels supports only standard speed.

`AgentModelSelection.speed` holds the selected level. A selection without `speed` uses standard speed. The speed follows the model through start, fork, model update, each turn, and the saved session record.

Send an explicit standard value to the runtime, so a native default cannot select another speed. Put a runtime-reported account restriction in `AgentModelCatalog.speedAvailability`.

### Message delivery

| Field | Meaning |
|---|---|
| `messageDelivery.minimumSteeringRuntimeVersion` | Lowest runtime version that supports steering. Use `null` when no version supports it. |

The Codex adapter sends the accepted message ID as `clientUserMessageId` for `turn/start` and `turn/steer`. It reads the same ID from `clientId` in native history. Queue recovery can then match the preceding turn even when two messages have the same text.

A runtime sets `canUpdateTurnSettings` on a live session when it can accept settings during the foreground turn. The host still waits for blocking questions and approvals. Without this capability, it waits for the foreground turn to end.

The Codex adapter sends the selected effort in `thread/start` and requests `features.step_model_switching` in the thread configuration. During a turn it sends model, effort, and speed changes with `turn/settings/update`. If the thread disables this feature, the destination model requires a different Node REPL review, or Codex returns `targetUnavailable`, the adapter shows a notice and keeps the selection for the next turn. The running turn keeps its original settings.

Use `runningTurnModel` in the live snapshot to report the model that accepts steers. The mobile file picker offers the attachment kinds that Queue or Steer can accept. The composer checks steer attachments against the running model and queued attachments against the next model. If the runtime omits this field, the composer uses the last user message that names a model. An explicit `null` prevents that lookup. Codex uses `null` on a resumed turn because its thread settings can differ from the active model. The user can steer with text or queue attachments until the model is known. The `model` field still gives the selection for the next turn.

Use `attachmentSupport.fileExtensions` when the runtime selects a decoder by file name. The extension list takes precedence over `mimeTypes` for that attachment kind. Codex accepts audio paths that end in `.wav`, `.mp3`, `.m4a`, `.webm`, or `.ogg`.

Send messages only to an existing prepared session using its current settings. Keep catalog reads and model or effort changes in separate operations.

A runtime without steering can still use the host queue. See [Queue and steering](#queue-and-steering).

### Goals

| Field | Meaning |
|---|---|
| `goals.minimumRuntimeVersion` | Lowest runtime version with native goals. Use `null` when the runtime has none. |
| `goals.supportsPauseResume` | The runtime can pause and resume a goal. Every runtime with goals can clear one. |

The runtime owns the goal state. OpenDucktor stores no goal data and runs no goal loop.

- The adapter reports the native goal in the `goal` field of the live snapshot. No field means no goal. Statuses are `active`, `paused`, `blocked`, `limit_reached`, `complete`, `waiting_for_message`, and `ended`, with an optional runtime `reason`.
- `controlGoal` runs one native goal action: set, pause, resume, or clear. It returns `command_accepted` with `commandName: "goal"` after the runtime accepts the action. It fails with the runtime reason when the runtime refuses. It never writes the snapshot goal.
- Goal mode of a workflow launch calls `controlGoal` with `set` instead of `sendUserMessage`. The launch holds its new session as running, so it skips the busy check of a `/goal` message.
- At resume, the adapter publishes the goal that its runtime restores.
- When the runtime starts the next goal turn by itself, the adapter emits `session_turn_finished` at each turn end. It keeps `activity: "running"` with `foregroundTurnActive: false` until the next turn starts. It emits `session_idle` only when the goal can no longer continue.

| Runtime | Native goal | Stop | Restore |
|---|---|---|---|
| Codex | Persistent turn or saved `thread/goal/*` goal | Pauses a saved goal before it interrupts the turn | Codex sends saved goals after `thread/resume` |
| OpenCode 2.2.1 or later | `opencode.goal` plugin, `/goal` command, `rpc.opencode.goal.changed` event | OpenCode pauses the goal with "Stopped by the user" | Plugin `get` |
| Claude | `/goal` input and `goal_status` transcript records | Keeps the goal; the next message continues it | Last `goal_status` record of the resumed chain |
| Antigravity 1.5.14 or later | `/goal <objective>` prompt and the goal markers of the reply | Keeps the goal; the next message continues it | Last `/goal` message and goal markers of the `session/load` replay |

- Claude answers a refused `/goal <condition>` with text alone, and starts a model turn only after it sets the goal. The first model frame after the command reply therefore confirms a set. Claude writes its transcript on a 100 ms timer, so the adapter does not wait for the `goal_status` record before it confirms.
- A Claude `goal_status` record with `met: true` reports a met goal, so the row shows `complete`. A record with `failed: true` reports an impossible goal, so the row shows `blocked`. A goal that ends for another reason, such as an unrecoverable error, shows `ended`.
- Claude runs a `/goal clear` as a command turn that does not work on the goal. Until that clear ends, the Claude adapter shows the goal as `waiting_for_message`, not `active`. Claude `controlGoal` writes this status itself.
- A side chat needs an accepted message ID to stay available after the user closes it. Reject `/goal <objective>` before the first message if the runtime only acknowledges the command.
- For the first `/goal <objective>` of an Antigravity side chat, use prompt delivery to record the accepted message ID. Put any copied context after `/goal` in the ACP prompt. Restore the context prefix before the command in live and replayed messages so the host can verify and hide it. Only the objective names the chat.
- Antigravity sends no goal state over ACP. It tells the agent of a `/goal` request to end its reply with `<!-- GOAL_COMPLETE -->`, or with `<!-- GOAL_CANCELLED -->` when the user asks it to stop. The adapter reads these markers live and in the replay, and removes them from the reply text. A stream holds back an end of the text that can still grow into a marker, so no part of a marker shows.
- Antigravity has no command that clears a goal. Clear removes a goal that the agent already ended with no runtime call. Otherwise it sends the stop message that the Antigravity documentation names, and the goal leaves when the agent cancels it. Until then, the row shows `waiting_for_message`. A cancel without that stop message ends the goal, so the row shows `ended`. A new `/goal` replaces the goal.
- For a new Codex session, the adapter disables saved goals if any visible model supports Persistent effort. A goal starts one Persistent turn with the objective as input and the current workflow instructions as context. The turn reports its effort in the transcript. After Codex accepts the objective, the adapter restores the selected effort for later turns with `thread/settings/update`. If the user did not select an effort, the adapter restores the model default. Select a model with Persistent support before setting a goal.
- Resume and fork requests leave `features.goals` unchanged. The adapter keeps existing saved goals. When a thread has no saved goal, the adapter reads its effective `goals` setting with `experimentalFeature/list`. A loaded thread can keep its original settings after reattachment. Select a different effort before starting or resuming a saved goal.
- Codex starts saved goal turns itself with the thread settings. Before a goal set or resume, the Codex adapter sends `thread/settings/update` with the selected model, effort, and speed. Codex has no request that changes the workflow context of those turns.
- Codex marks the goal `blocked` when a turn fails, so the session goes idle. After an interrupt that did not pause the goal, Codex starts the next goal turn when the thread is idle.
- A release does not end a goal. Before task cleanup releases its sessions, it sends Stop to each session with an active goal. If a Stop fails, the cleanup releases no session.
- The OpenCode goal plugin `opencode.goal` is not a protected plugin, so a config entry `"-opencode.goal"` in `plugins` turns it off. The goal read then fails with `rpc.unavailable`, and the adapter reports no goal. A `/goal` command fails with `CommandNotFoundError`, and the adapter names the config entry in the reason.
- The OpenCode goal plugin writes no user message for `/goal <objective>`. It writes a synthetic message with `metadata.source: "goal"`, and only the message that starts a goal has a `description`. The adapter shows that message as the user message `/goal <objective>`, live and in history. It reads the objective from the `<untrusted_objective>` block and undoes the escapes of `&`, `<`, and `>`.

### Text generation

The `agent_runtime_generate_text` host command asks one runtime model for one text. The input names the repository, the model, the instructions, and the prompt. The command returns the final text of the model. Each feature that needs generated text uses this command, with its own instructions.

- The runtime keeps no session and changes no files.
- Turn off every hook, tool, child agent, MCP server, and web search that the runtime lets a client turn off.
- Hooks and notification commands that managed runtime settings enforce can still run. The user approved this exception.
- If managed settings undo a setting that the adapter uses to turn one of these off, fail before the prompt goes to the runtime. Name the setting in the error.
- Stop the request when the host abort signal fires.
- The caller sends all the material that the model needs in the prompt.
- Each live session adapter provides `textGeneration`.
- A JSON generation returns one JSON object of the answer schema of the caller. Constrain the answer to the JSON Schema of that answer schema when the runtime can. Otherwise, put the JSON Schema in the instructions.
- Check a JSON answer with the answer schema before you return it. An answer that does not fit fails, and the error names the fields that do not fit.

| Runtime | Request | Isolation | JSON answer |
| --- | --- | --- | --- |
| Claude | One `query()` with a string prompt | No tools, no MCP servers, no hooks, no saved session, and one turn. The instructions replace the system prompt. | `outputFormat` with the JSON Schema. The answer is `structured_output`. |
| Codex | `thread/start`, one `turn/start`, then `thread/unsubscribe` | An ephemeral read-only thread with no environment and no approvals. The thread configuration turns off the features and MCP servers that Codex turns off for its own title threads. Built-in tools that need no environment, such as the clock, can stay. The text is the final agent message of the turn. | `outputSchema` of `turn/start`. The final agent message is the JSON text. |
| OpenCode | `generate.text` | One stateless model call. The instructions start the prompt. | `generate.text` has no schema option. The JSON Schema goes into the instructions, and the answer is the JSON object of the text. |
| Antigravity | `session/new`, one `session/prompt`, then `session/close` on the shared `agy acp` process | A new empty temporary directory, no MCP servers, and the instructions as the system prompt. A tool call, permission request, or question fails the generation. ACP has no switch that turns off tools. Antigravity keeps the session in its history. | ACP has no schema option. The JSON Schema goes into the instructions, and the answer is the JSON object of the text. |

Antigravity keeps a session for each text generation. This is the only exception to the first rule above, and the user accepted it.

### History

| Field | Meaning |
|---|---|
| `history.loadable` | A supported API can load a stored session |
| `history.fidelity` | `none`, `message`, or `item` detail |
| `history.replay` | `none`, `snapshot`, `turn_items`, or `event_replay` rebuild |
| `history.stableItemIds` | Item IDs stay stable across reads |
| `history.stableItemOrder` | Item order stays stable across reads |
| `history.exposesCompletionState` | History marks running and finished items |
| `history.limitations` | Native limits that callers must know |

A local host reads the whole history of an OpenCode or Codex chat. The Claude and Antigravity adapters keep only the newest messages of a limited read, so a local host reads their chats in the compact pages of a remote client: 600 messages or 1.5 MB at most for each page. The user loads older pages with **Load earlier messages**, and a tool detail loads when the user opens it. Set the choice for a new runtime in `LOCAL_HISTORY_IN_PAGES` in `packages/frontend-core/src/queries/agent-session-history.ts`.

### Approvals

| Field | Meaning |
|---|---|
| `approvals.supportedRequestTypes` | `command_execution`, `file_change`, `permission_grant`, or `runtime_tool` |
| `approvals.supportedReplyOutcomes` | `approve_once`, `approve_turn`, `approve_session`, `approve_always`, or `reject` |
| `approvals.omittedPermissionBehavior` | `deny` or `requires_explicit_response` |
| `approvals.pendingVisibility` | Pending input appears in `live_snapshot`, `history`, or both |
| `approvals.canClassifyMutatingRequests` | Adapter can identify a request that can change state |
| `approvals.readOnlyAutoRejectSafe` | Adapter can reject a mutating request for a read-only role |

### Questions

| Field | Meaning |
|---|---|
| `structuredInput.supportsQuestions` | Runtime can ask a structured question |
| `structuredInput.supportsMultipleQuestions` | One request can contain more than one question |
| `structuredInput.supportedAnswerModes` | Supports `free_text`, `single_select`, or `multi_select` |
| `structuredInput.supportsRequiredQuestions` | A question can require an answer |
| `structuredInput.supportsDefaultValues` | A question can have a default |
| `structuredInput.supportsSecretInput` | Input can be hidden |
| `structuredInput.supportsCustomAnswers` | User can answer outside listed choices |
| `structuredInput.supportsQuestionResolution` | Adapter can resolve a pending question |
| `structuredInput.pendingVisibility` | Pending questions appear in `live_snapshot`, `history`, or both |

### Prompt input

| Field | Meaning |
|---|---|
| `promptInput.supportedParts` | Typed parts such as `text`, `slash_command`, `file_reference`, `folder_reference`, `skill_mention`, `subagent_reference`, `app_mention`, `plugin_mention`, or `runtime_specific` |
| `promptInput.supportsAttachments` | Adapter can encode a file attachment |
| `promptInput.supportsSlashCommands` | Runtime lists and runs slash commands |
| `promptInput.supportsFileSearch` | Composer can search native file and folder references |
| `promptInput.supportsSkillReferences` | Composer can send a typed skill reference |
| `promptInput.supportsSubagentReferences` | Composer can send a typed subagent reference |

#### Attachments

`promptInput.supportsAttachments` says that the adapter can encode an attachment. `AgentModelDescriptor.attachmentSupport` says which `image`, `audio`, `video`, or `pdf` types the model accepts. A type can also have a MIME allowlist.

If `attachmentSupport` is absent, the runtime did not provide model attachment data. The composer rejects an unsupported kind or MIME type.

An attachment part has an ID, local path, name, kind, and optional MIME type. In a browser, the frontend asks the host to stage the `File`, then sends the staged path.

Encode each attachment in the runtime's native prompt form. Keep the staged path in the encoded part so a later history read can restore the local preview.

A prompt cannot mix a slash command and attachments because a slash command uses a separate native call.

### Optional features

`optionalSurfaces.supportsTurnGenerationRate` lets a runtime report measured tokens per second on a completed assistant reply. The footer uses the runtime that produced the reply. The metric comes from live events and native history and is separate from the session speed setting.

| Field | Meaning |
|---|---|
| `optionalSurfaces.supportsProfiles` | Runtime lists agent presets (shown as Agent in the UI; wire field `profileId` stays unchanged) |
| `optionalSurfaces.supportsVariants` | Runtime lists model variants such as reasoning effort |
| `optionalSurfaces.supportsTodos` | Native tasks map to OpenDucktor todos |
| `optionalSurfaces.supportsDiff` | Runtime provides session or workspace diff |
| `optionalSurfaces.supportsFileStatus` | Runtime provides file status |
| `optionalSurfaces.supportsMcpStatus` | Runtime provides MCP connection state |
| `optionalSurfaces.supportsImageGeneration` | OpenDucktor can display native generated images |
| `optionalSurfaces.supportsRunningCommandOutput` | The runtime sends the output of a shell command while the command runs |
| `optionalSurfaces.supportsSubagents` | OpenDucktor can observe native subagent work |
| `optionalSurfaces.supportedSubagentExecutionModes` | Supports `foreground` or `background` subagents |

## Descriptor rules

- Every runtime supports `fresh` and `text`.
- Fork mode, fork support, and fork targets agree.
- Item history requires a loadable API, stable IDs, stable order, and completion state.
- A runtime without loadable history uses `none` for fidelity and replay.
- Approval support includes `reject` and at least one approval result.
- Read-only auto-reject requires mutation classification and rejection support.
- A runtime without questions leaves all question detail empty.
- A runtime with questions has an answer mode and can resolve the question.
- Live pending-input visibility requires pending-input snapshots.
- Slash command, file search, skill, and subagent flags agree with `supportedParts`.
- A runtime without subagents has no subagent execution modes.
- A runtime without goals cannot pause or resume a goal.

Shared code reads runtime behavior from the descriptor or the host traits, never from the runtime kind. Clients read the descriptor, and a table by runtime for a fact that only the client needs. Only the host and its MCP server read `RUNTIME_HOST_TRAITS_BY_KIND`, so its fields stay out of the remote protocol. Set `sessionOwnsProcess` only when a release ends the process of the session and the native history keeps what the transcript shows. The host then releases a completed [subagent](external-mcp.md#subagent-tools).

| Field | Source | Meaning |
|---|---|---|
| `enableOnDiscovery` | Descriptor | A discovery that finds a valid executable turns the runtime on. When it is `false`, a discovery only fills the executable path. |
| `sessionTitleSync` | Host traits | When the host pushes a Workspace Session title to the native session: `immediate`, `after_turn`, or `none` for a runtime without rename. |
| `mcpCaller` | Host traits | How the managed MCP server knows the calling session: `call_meta` with the `_meta` key of each call, `process_session` in `ODT_RUNTIME_SESSION_ID`, or `process_binding` in `ODT_RUNTIME_CALLER_BINDING_ID`. |
| `LOCAL_HISTORY_IN_PAGES` | Frontend core | A local host reads the chats of the runtime in pages. It stays in the client, so it is not a part of the remote protocol. See [History](#history). |
| `serverProcess` | Host traits | The program, subcommand, or option of the runtime process that serves another app. Process lists mark it as an agent runtime server. |

`runtimeCapabilityKeyValues` defines product gates.

| Policy | Capability keys |
|---|---|
| Required | ODT workflow tools, read-only auto-reject, start modes, and prompt parts |
| Optional | Steering, goals, history, approvals, questions, attachments, slash commands, file search, skill and subagent references, profiles, variants, todos, diff, file status, MCP status, generated images, and subagents |

| Role | Required scopes |
|---|---|
| Spec | `workspace` |
| Planner | `workspace` |
| Builder | `build`, `workspace` |
| QA | `task` |

Accept a runtime definition only when its schema is valid, it can run workflow tools safely, all role scopes exist, and each launch action has a supported mode. A default runtime must support every role.

## Shared behavior

### Session state

OpenDucktor owns root-session admission. Start, resume, and fork controls register returned runtime metadata before a session enters the live-state list. A runtime adapter cannot scan a native session list to add roots. A runtime event can add a descendant only when OpenDucktor registered its parent.

OpenCode root creation and fork setup write the configured workflow role prompt or custom workspace prompt to a native instruction entry before the first input. Reattachment keeps the stored prompt when the caller supplies no new prompt. Reattachment does not require a stored prompt, because conversations from OpenCode V1 have none. Each new turn writes the current prompt before the input. These operations configure allowed and blocked OpenDucktor MCP tools through native session permissions.

Native OpenCode subagents, nested subagents, and custom command children use their native agent configuration and instructions. OpenDucktor does not copy a parent workflow prompt into them or require an OpenDucktor instruction entry before they run. The parent agent chooses which instructions to include in each delegation prompt. Native children inherit session permissions and metadata at creation. OpenDucktor keeps the parent's task and role association and applies its mandatory permission controls when it attaches a child. A child setup failure reports a fault for the registered parent and keeps other sessions active.

Route native OpenCode session events by their admitted session ID. The event envelope's `location` comes from the publisher's context. A background completion can carry another directory. Verify session identity from native session reads and the `location` payload of `session.created` and `session.moved`. A changed session directory fails observation; a different publisher directory does not change the session association.

OpenCode supports custom slash commands in every session, typed `$` skill references, subagent references, and current context usage from the last measured assistant message. Native todos remain unavailable. Agent preset names remain visible. OpenDucktor uses theme colors instead of native agent colors.

The workflow tool list covers only `odt_*` operations. Native tools keep their configured permissions. In OpenCode V2, call advertised native tools such as `shell` and `subagent` directly. Call only tools from the Code Mode catalog through `execute`.

Reattachment replaces obsolete mandatory permission blocks only when their ownership spans match the native rules. It keeps user rules, saved creation settings, and rules whose ownership cannot be proved.

On reload, the host reads exact root references from durable task session records. A live-state adapter reads only those roots and their verified descendants through exact native APIs. It cannot list native sessions to claim new live roots. The explicit import flow below is a separate discovery path.

A refresh of the OpenCode sessions reads each linked session tree in full, because OpenCode has no event or list that proves that a shown session is current. It reads the sessions that the host does not show yet in one turn, and publishes them. Then it reads each other tree in its own turn, so the live events of all sessions pass between two turns. A turn holds only the native events, not the signal lane of the host. A failed publication does not stop the later turns, and the refresh returns the first error at the end. A native stream reconnect still restores all sessions in one turn, because the events between the two connections are lost.

One rule decides between a read and a live change. If a session changed between the request of its turn and the commit of the result, the session keeps its live state, and the refresh reads its tree once more after the other trees. Each event, host call, and release counts as a change. A refresh reads a tree twice at most, so it also ends for a session that changes all the time. Such a session keeps its live state until the next refresh. The host applies the result of a turn after the signals from before its read, and before the signals from after it. Thus an old signal does not replace the result, and the host knows a new session before its next event.

OpenCode commits almost every value before it publishes the event: the title, the start time, the parent, a new or a deleted child, the revert, the messages with the context use, the queued inputs, and the goal. It also adds a new turn, approval, or question before the event. Thus a read after the event has the new value. Before you add a field, check this order in the OpenCode source. Two values can be late:

- **An ended turn:** `session.active` lists it until OpenCode settles the execution. OpenCode stores `time.idle` before the event, so a read ignores `session.active` when `time.idle` is later than `time.busy`. `time.busy` needs OpenCode 2.2.2 or later. With an older version, such a turn can show as running until the next refresh.
- **An answered approval or question:** OpenCode publishes the answer, then removes the request. For an approval with a grant, it saves the grant in between. A turn reads the session before the requests, so the removal comes first in practice.

OpenCode does not know about a released child, so the next read of its parent adds the child again.

A turn removes a session only when no linked session of another turn owns it. A session that was released before its turn is not read. A linked child is read with the tree of its linked parent, so the parent comes first. A session that failed in one turn is not read again in the same refresh.

Prompt submission keeps a running lease through preparation and native admission. An old native idle event cannot mark it idle before OpenCode confirms work or a terminal outcome. An empty conversation stays idle.

OpenCode V2 returns a native input ID for `/compact`. Keep its pending activity until that input is delivered, canceled, or removed from the native inbox. A different execution's terminal event does not consume it. Custom slash commands return no input ID, so reject them before submission while execution or other input preparation is active. They remain available for every role when the conversation is idle.

A rejected submission releases its preparation lease and reports the last observed native execution state. A failed reconnect restore keeps the transcript, marks its status unavailable, and removes stale pending request occurrences. Native approval and question replies do not require the OpenDucktor MCP bridge to be connected.

Restored transcript events carry `provenance: "baseline"`. They update the transcript without changing live activity or ending an execution episode.

Resume keeps the current running turn, approval, or question until a newer native event replaces it. One ordered coordinator applies control results and native events.

The persistence observer does not call the runtime inside the publication or lock scopes. A runtime-visible follow-up, such as a session rename, runs after those scopes release.

Renderer attachment subscribes to the ordered channel first, then reads the repository snapshot with `agent_session_live_attach`. The snapshot carries the host sequence of the last state change that it covers. The attachment drops older state changes and delivers the other changes in stream order.

Map native completion, stream end, runtime failure, stop, and release as different events. Final release removes the session tree and rejects unresolved requests.

When the adapter cannot read the current status of a session, it reports a session-scoped `fault` with `statusUnavailable`. If it keeps the last snapshot, it also sets `statusUnavailableReason` on that snapshot. Keep the reason through context, title, and other updates that do not read the status. Clear it with the next status read or live status event. That change makes the snapshot differ, so an unchanged successful read still publishes the recovery. Other session faults keep the live status.

A status read can overlap other updates. When a live status event, a control result that sets the status, or another successful read confirms the status during the read, ignore the status of the read. When only context, title, or pending input changes during the read, apply only the status of the read and keep the newer data. A failed read does not confirm a status, so a successful read that overlaps it still clears the failure.

Current context use is live state, not total result use. If a direct read races stream events, queued events set the baseline and an event processed during the read wins.

### Transcript and history

Live and loaded items use the same identity, role, order, time, completion, error, tool name, display parts, prompt references, todos, subagents, and compaction meaning.

Feed thin native live and history readers into one projector. Use the public SDK or API for history. Claude uses one read-only streaming JSONL reader because the SDK message reader excludes earlier turns after compaction. Its shared retention policy runs before memory or temporary disk storage. A history read does not resume the session, consume live events, discover pending input, or change live state.

Use native fields to classify tool-result wrappers, synthetic messages, queue operations, command output, compaction, and child delivery. Do not classify them by displayed text or a regular expression.

Use stable native IDs when present. Deduplicate by ID and lifecycle, not message text. Keep tool proposal, queue, execution, progress, and completion separate. Measure duration from native execution start. If history omits that point, omit duration.

Report a shell call that exits with an error code as failed, with the exit code in its error. Codex and Claude report it as failed. OpenCode reports it as completed, so the `opencode` adapter reads the exit code. Report a call that the user or a policy declined as cancelled, not as failed.

The Usage page is the one exception to the public history rule. It must work without a running runtime or its executable, so its readers in `packages/host/src/adapters/usage` read the native history files and the OpenCode database read-only. They stay apart from the runtime adapters and never change live state. See [Usage](usage.md).

On `thread/resume`, the Codex adapter requests the latest turn with `itemsView: "full"`. This restores the active turn and its unfinished items even when Codex sends no separate start events. The host marks the response in stream order. The adapter applies earlier events before restoring the active turn and its unfinished items. It skips updates that those items already include. It then applies later events in order. The adapter combines plan, reasoning and command deltas at the running tool update interval. It publishes the first delta immediately and sends pending text before the next item starts. A completed item replaces its pending update. A turn completion clears only the buffers of that turn.

The Codex adapter sends `thread/resume` to open a thread during session preparation or import, or when a continuation finds no open session. It runs one open of a thread at a time. Session preparation, a continuation, and a scope bind check the open sessions after they wait, so they reuse the session of an earlier open. Preparation can resume an open session to bind a missing scope, retry a failed title update or verify changed delegation permissions. An active turn must end before its delegation permissions can change. An import resumes the thread and keeps the lock until the workspace attaches or disposes the source. Codex sends token usage only in `thread/tokenUsage/updated`. A context read returns the last value from the stream and never resumes the thread. When a paginated thread that is not a fork opens, Codex sends its last usage again. Other threads show usage after their next turn. Codex drops the pending requests of a thread when a turn starts, and those of a turn when it ends, without a notice. The adapter resolves its copies at the same points. Stop interrupts the turn and ends the background terminals. The session stays open, because Codex keeps an interrupted thread loaded and subscribed. Resume starts a turn without user input. Codex ends an interrupted turn with a note that it stopped on purpose, so the adapter adds an application context entry that tells the model to continue. Each entry has its own key, because Codex skips a context set that did not change.

A release of a Codex session sends `thread/unsubscribe` only when the adapter knows that the thread ended a turn, is idle, never had a subagent, and is no subagent. It knows this for a thread that it started, and for a thread whose complete history it read while the session was open. In all other cases the thread stays loaded until the runtime stops, also after a reopen and a second release, because an unload loses old subagents, background commands, and a thread without a saved turn. Codex reports a reopened thread as idle while a background command runs, and its history does not name the command. Codex unloads an idle thread without a subscriber after 60 seconds from Codex `0.154.0`, and after 30 minutes from `0.121.0`. The unload ends the MCP processes of the thread. An older Codex stops a running turn at once, so the adapter sends nothing to it or to a Codex with an unknown version. A reopen waits for the answer of a pending `thread/unsubscribe`. The host reports a failed request as a background failure, and the release still succeeds.

A paginated history read can omit unfinished items. For the last active turn, the adapter adds missing command, plan and reasoning items from the live stream. It keeps the stored item when both sources return the same ID.

Codex indexes reasoning summaries and details separately. The adapter updates each section at the reported index and sends the full reasoning part with the summaries first.

During import, the adapter holds notifications and server requests in order until the workspace registers the session. If the import fails, it discards them. The adapter uses each started item as the current text, reasoning, plan, file changes, command output, or sleep state. A running sleep shows its requested duration. A steer message wakes the agent.

Codex sends the output of a running command in `item/commandExecution/outputDelta`. The Codex adapter shows it on the running command at most once each `RUNNING_TOOL_UPDATE_INTERVAL_MS`, the interval at which a client shows running tool updates. It keeps the last 24,576 Unicode code points so that a new chunk can follow the 20,000 code points from `thread/resume`. The adapter limits the output because each update sends all of the kept output. It stops at the end of the turn, because a running update after the turn shows the session as working again. The completed item gives all of the output. Codex starts to send output after the command starts, so the running output can miss the first lines. OpenCode V2 writes running shell output to a file and sends no running output. The Claude Agent SDK sends only the run time of a running tool in `tool_progress`, so a running Claude command has no output. `optionalSurfaces.supportsRunningCommandOutput` of each runtime descriptor says whether the runtime sends running output. The tool details show the `Live` label only for such a runtime.

Keep the original tool ID and reason for success, failure, and denial. Read applied file edits from structured results or supported hooks. Keep previews from tool input separate from confirmed file changes. Do not reconstruct applied changes from private transcripts.

Keep prompt parts typed until the adapter encodes them. History must rebuild the same command, skill, file, attachment, and subagent parts as the live stream.

OpenCode V2 reads its skill catalog with `client.skill.list` for the session working directory. The composer uses `$` for skill references. The adapter sends each selected native skill ID and its mention positions through `skills` on a prompt or command request. OpenCode loads the skill content. The adapter converts native skill references to shared `skill_mention` parts for acceptance, queued input, live delivery, and history. The existing user message renderer displays inline skill chips.

Show the initial system instructions once before the first user message. Keep later native instruction changes in history. Routine profile selection and successful completion update session state without extra system messages.

OpenCode marks an interrupted step with the native `aborted` error type. Keep its interrupted tool details, but do not report the step as a turn error. Its interrupted execution produces one cancellation notice with the native message ID in live output and history. This notice replaces the local stop confirmation when both describe the same stop. Keep baseline provenance through the transcript consumer. A restored interruption must not clear a current stop request or end a new turn.

OpenCode stores the OpenDucktor role prompt in the `openducktor.workflow` instruction entry. Read this entry with the native messages for both history and live restoration. Do not use a later native instruction update or current prompt settings as the stored role prompt. Do not show native instruction updates or loaded instruction files: they only set the context of the model.

The host saves the turns of every runtime from the ordered live stream in `agent_session_turns`, as [Host database](host-database.md#agent-session-turns) describes. A history read adds the saved times, model, duration, and stop notice where the runtime history has only approximate times. Entries with exact native times stay as the runtime reports them. Adapters do not save or read turns.

### Configuration and catalogs

Use supported SDK options to inherit native auth, providers, settings, instructions, models, skills, commands, permissions, sandbox rules and MCP servers. Use the native login of the operating system user for the default profile on both embedded and standalone runners. Do not edit user settings or parse private config files outside the supported [Agent assets](#agent-assets) operations.

Store runtime profiles on the selected runner. Two runners can have different settings for the same profile ID. Use the existing login folder setting for a separate Codex or Claude account.

OpenDucktor can add session workflow tools, MCP servers, hooks, or instructions. Keep unrelated native config.

Read the effective model catalog from the runtime so proxy and third-party providers remain present. Use native metadata to separate commands, bundled workflows, user skills, and model skills. Keep a bounded classification rule in one runtime module only when the API has no type field.

OpenCode catalog reads register their repository and working directory with the owned runtime adapter. Catalog update events invalidate these scopes even before a live conversation exists. A directory event changes only matching scopes. A global event changes each known repository once. Runtime release clears the registered scopes.

Set `modelsOnly` on a host catalog read that uses only `models`, such as the model check before a launch or a model change. Claude then starts its catalog process without the wait for the MCP servers of the user, because only the command and skill lists need them. Do not use `forSubagent` for this purpose. It sets `strictMcpConfig`, and Claude Code [exits on that option](https://code.claude.com/docs/en/managed-mcp#servers-passed-with-mcp-config-or-strict-mcp-config) when the computer has a `managed-mcp.json` file.

For workspace setup, `agent_runtime_preview_models` reads Claude, Codex, or OpenCode models through a short-lived native session or process. The host checks the Git path, or uses the home folder when the request has no path. It does not connect the OpenDucktor MCP bridge, and closes the session or process after the read. Keep this preview out of the host runtime registry and use a separate frontend query key.

For an OpenCode preview, subscribe to native events before reading the plugin inventory. If the inventory is empty, wait for `plugin.updated` for the canonical checkout directory before reading the models. The server can accept requests before the plugins have registered their models.

Keep names that the runtime accepts. A bad catalog entry fails that catalog request and names the entry. It does not block history or session reads.

A Claude catalog read does not wait for the MCP servers of the user before its first answer. Claude has its models, commands, skills, and subagents at once, and only the prompts of the MCP servers come later. The host sends this partial catalog in the `runtime_catalog_partial` live event. Then the same `claude` process waits for the servers, 5 seconds at most, and the answer of the read is the complete catalog. For the wait, the host sends a message with `shouldQuery: false`, which starts no model request. A client shows a partial catalog only while it has no catalog and its read still runs. Thus a lost event only removes the early view. When Claude does not confirm the end of the wait in 8 seconds, only the command and skill lists fail, and the models stay available. A `CLAUDE_CODE_MCP_STARTUP_WAIT_MS` value in the Claude settings of the user replaces the limit of 5 seconds.

Use the model ID that the runtime reports for a turn as `AgentModelDescriptor.modelId`. History, steering checks, labels, and imports then match the catalog exactly. List each model once. Put each runtime alias that points to the model, such as the Claude `opus` row, in `aliases`. `resolveSavedModelAlias` converts a saved alias to the current `modelId`. The Claude `default` row points to the session default model. It sets `defaultModelsByProvider` and adds `default` to the aliases of that model. A Claude row without `resolvedModel` fails the catalog read with an update action.

Claude tool availability uses optional `toolAvailability` maps in the default and role policy fields. A missing default map disables `Artifact`, `ArtifactComments`, and `ArtifactData`. An explicit map replaces these initial choices; omitted keys and `true` values add no exclusion. A missing role map inherits defaults, an explicit role map replaces them, and an empty role map enables all tools by preference. Removing the role's field restores inheritance without changing its other policy fields. These maps use config version `4`; old data remains readable, but older app versions can reject the new field.

`agent_runtime_claude_tool_catalog` reads the exact ready Claude service without a workspace. The adapter initializes a short-lived, non-persistent SDK query in the user home directory with the native default model. It checks that Claude advertises the built-in `/context` command, submits that local command, and reads the public `system/init.tools` list. This starts no model prompt and adds no OpenDucktor MCP binding. The list includes deferred built-in tools. The adapter excludes MCP names and closes the query after success, failure, or cancellation. Missing metadata or a missing built-in command fails with an update action. It does not become an empty catalog or block session startup.

The [SDK reference](https://code.claude.com/docs/en/agent-sdk/typescript#sdkcontrolgetcontextusageresponse) states that Claude leaves `systemTools` and `deferredBuiltinTools` unset. They cannot supply this catalog. The SDK's init list still calls the `Agent` tool `Task` for compatibility. The catalog, effective settings, exclusions, and authorization use the current `Agent` name. If saved settings contain both names, an exclusion wins. Reading these settings does not rewrite them. Editing the Agent choice saves one current-name entry.

The Claude settings editor retains Artifact and saved names when they are absent from a successful catalog. A failed read retains the draft and shows a retry action. Catalog availability can differ by provider, model, platform, and project policy. The editor and adapter share known native limits through `CLAUDE_RESERVED_TOOL_LIMITS`. A saved reserved tool such as `EndConversation` shows a reason and no disable switch even when catalog metadata is absent, loading, or failed. The editor can clear a saved exclusion for a reserved tool in each of these states. The adapter still enforces the limit at session startup.

Tool availability uses the same default and role layout as the other runtime settings. Defaults stay visible. The Role overrides switch shows each workflow role with an Inherited or Use this list choice. Use this list copies the current default choices before edits. Each list has its own search. Inherited removes only that role's tool map, and turning Role overrides off clears all tool maps while keeping other role settings. An explicit empty map remains a role override with all tools enabled by preference.

Native feature access is separate from OpenDucktor's exclusions. [Claude's Artifact availability contract](https://code.claude.com/docs/en/artifacts#availability) states that Artifact tools are off by default in SDK sessions and also depend on account, provider, and organization policy. Enabling an Artifact preference removes its OpenDucktor exclusion; it does not activate the native feature. Claude's `/context` output groups built-in tools into token totals rather than listing each name. Check the native init tool list when testing individual definitions, and compare matching session contexts when using these totals.

Saved tool choices apply to fresh and forked sessions through a fixed native exclusion set. The adapter combines exact whole-tool `disallowedTools` entries with mandatory role exclusions and keeps the native tool preset. Root and child authorization deny excluded tools before approvals or questions. Denial events retain the native reason and explain the session preference. Enabling a preference grants no permission. Existing, resumed, imported, and continued sessions receive no new tool map, and tool-choice saves do not restart the shared runtime.

### Agent assets

The Agent assets page lists and edits the skills, subagents, and MCP servers of each runtime, at user level and at repository level. The host reads and writes the native files of the runtime. OpenDucktor stores no copy of these assets.

| Part | Path |
|---|---|
| Commands | `AGENT_ASSET_COMMAND_CONTRACTS` in `packages/contracts/src/agent-asset-schemas.ts` |
| Service | `packages/host/src/application/agent-assets/agent-asset-service.ts` |
| Port | `RuntimeAgentAssetPort` in `packages/host/src/ports/runtime-agent-asset-port.ts` |
| Locations | `agent-asset-locations.ts` in `packages/host/src/adapters/agent-assets` |
| Shared adapter | `createRuntimeAgentAssetAdapter` in `runtime-agent-asset-adapter.ts` in the same folder |
| Native editors | `asset-stores.ts`, `config-table-store.ts`, and `native-documents.ts` in the same folder |
| Runtime formats | `<runtime>-agent-store.ts`, `mcp-table-dialects.ts`, `opencode-table-dialects.ts`, `claude-settings.ts`, and `codex-skill-policy.ts` in the same folder |

#### Add a runtime

1. Add the native folders and config files of the runtime to `agent-asset-locations.ts`. Give each location its level, its source, and the runtimes that read it. A rule that the runtime keeps outside the entry files, such as a policy file or an off state in a settings file, goes in `withReaderRules` there. Then the rule applies to each store that the runtime reads, for every runtime that lists the store.
2. Write `<runtime>-agent-asset-behavior.ts`. Implement `RuntimeAssetBehavior` and build the port with `createRuntimeAgentAssetAdapter`.
3. Give the port to the live adapter of the runtime as `agentAssets`.
4. Add the runtime to the toggle table below.

| Member | Job |
|---|---|
| `readSettings(ctx, { catalog })` | Read the native settings that the other members use, such as policies and disabled names. With `catalog: true`, also read the native catalog. Only a full list sets it. |
| `state(ctx, store, entry, base)` | Tell if an entry is on, and if the page can toggle it. `base` is the state that the entry gives: an entry with its own toggle field, such as `enabled = false`, has a toggle. Return `null` when the runtime does not read the entry. |
| `rank(ctx, record, storeOrder)` | Rank the copies of one name. `storeOrder` is the place of the store, or of an API definition, in the load order of the runtime, or `null`. The highest rank is the copy that the runtime uses. `null` means that the runtime never uses the copy. |
| `extras(ctx, fileRecords, { catalog })` | List the definitions that no file store holds, such as entries of a runtime config file and plugin assets. Without `catalog`, list only the entries of the config files. |
| `setEnabled` | Optional. Write the toggle in the native settings that the runtime reads. The adapter calls it only for a definition whose state has a toggle and whose store has no toggle field of its own. Without it, the runtime has no such setting. |
| `mcpConnections`, `startMcpSignIn` | Read the MCP connection state, and start an MCP sign-in. |
| `nameRules` | Give the name rule of the runtime for each kind, as a pattern and the rule in words. Use `ANY_CASE` and `LOWER_CASE` when they match. |

#### Rules

- Show the copy that the runtime uses. Follow the load order and the policies of the runtime, and use the native catalog to confirm the result when the runtime has one. The other copies stay listed, are not active, and have no toggle.
- An edit changes only its own entry. Keep comments, format, and the other entries.
- A write fails when the file changed after the read, when the name exists, or when its real destination is outside the repository. The service checks the native text of every target before the first write.
- Repository writes go only to the main checkout of the workspace. A write whose real destination is outside the repository fails. The Claude CLI writes for Claude user and local MCP entries are the only exception.
- A location resolves to its real path, so a linked folder and its target are one location. The level of a location comes from the path that the runtime reports, not from the target of a link.
- Never return MCP environment or header values. A Claude CLI error never quotes the CLI output or its arguments, because `claude mcp add-json` gets secret values as arguments. A save that keeps a value reads it from the copy that the save edits.
- A change applies to sessions that start after it. After a skill change, `assetsChanged` asks Codex to reload its skill catalog. OpenDucktor asks no other runtime to reload, but OpenCode and Codex can load other changed files on their own. A running Antigravity session needs `/skills reload`, because ACP has no reload call.

| Runtime | Skill toggle | Subagent toggle | MCP toggle | MCP sign-in |
|---|---|---|---|---|
| Claude | `skillOverrides.<name>: "off"` | `permissions.deny` with `Agent(<name>)` | `disabledMcpjsonServers` for standalone `.mcp.json` entries; `deniedMcpServers` when a user or local copy exists | CLI instructions: `claude mcp login <name>` |
| Codex | `[[skills.config]]` in the user `config.toml`; none for repository skills | None | `enabled = false` in the entry | `mcpServer/oauth/login` |
| OpenCode | `policies` deny rule with `skill.use` | `disabled: true` in the front matter | `disabled: true` in the entry | `integration.oauth.connect` |
| Antigravity | None | None | `"disabled": true` in the entry | None |

#### Runtime notes

- Claude toggles write `~/.claude/settings.json` for user definitions and `.claude/settings.local.json` for repository definitions. OpenDucktor never writes `~/.claude.json`. It changes Claude user and local MCP entries with `claude mcp add-json` and `claude mcp remove`.
- Codex has no app-server request that writes a project `config.toml`, so the host edits Codex files directly.
- OpenCode loads assets from many config sources, which the host gets from `config.get`. The skill catalog names the file of each skill that OpenCode uses, so that copy is active. The agent catalog gives no file, so the store order picks the active agent copy among the agents that the catalog holds. OpenCode removes a turned-off skill or agent from its catalog, so for such an asset the store order decides. Catalog assets that no store holds, such as built-in agents or skills of a `skills` entry, are read-only. MCP servers of config files that OpenDucktor does not edit are read-only.
- Antigravity has no live calls for assets, so the host reads and writes its files only. The live adapter gets the port from `createAntigravityAgentAssetAdapter` in `antigravity-agent-asset-behavior.ts`.
- Antigravity skills come from `<repo>/.agents/skills` and `~/.gemini/config/skills`. A new user skill goes to `~/.gemini/config/skills`.
- The `entries` of `<repo>/.agents/skills.json` and `~/.gemini/config/skills.json` add skill folders. A path is absolute, starts with `~/`, or is relative to the repository root. `include_only` and `exclude` are patterns that match the whole folder name. Antigravity does not read a skill that a filter leaves out, so the page does not list that copy for Antigravity.
- Antigravity uses the first copy of a skill name in this order: `<repo>/.agents/skills`, workspace `skills.json` entries, `~/.gemini/config/skills`, built-in skills, user `skills.json` entries.
- Built-in skills in `~/.gemini/antigravity-cli/builtin/skills` are read-only.
- Antigravity subagents are Markdown files in `<repo>/.agents/agents` and `~/.gemini/config/agents`, with `name` and `description` in the front matter. The page also lists `<name>/agent.md` folders. A new subagent goes to `<name>.md`. A workspace subagent wins over a user subagent.
- Antigravity MCP servers come from `~/.gemini/config/mcp_config.json`. A save writes `url` and removes the legacy `serverUrl`. The host keeps `disabled` and `oauth` as they are on a save.
- The skills and MCP servers of the plugins in `~/.gemini/config/plugins` are read-only. A plugin MCP server name is `<plugin>_<server>`. A plugin is on when `plugins.<plugin>.enabled` in `~/.gemini/config/config.json` says so. Without that entry, a plugin is on unless its `plugin.json` has `"disabled": true`.
- OpenDucktor does not support these Antigravity parts: repository MCP servers, `inherits` in `skills.json`, the `.agent`, `_agents`, and `_agent` roots, workspace and built-in plugins, and `plugins.json`. Antigravity has no setting that turns off one skill or one subagent. ACP gives no MCP connection state and no MCP sign-in.

#### Per-session MCP servers

Users can turn configured MCP servers on or off before a session starts or when they fork a session. Started sessions show read-only live MCP status from `agent_runtime_load_session_mcp_servers` instead of stored overrides. `SessionMcpService` in `packages/host/src/application/agent-assets/session-mcp-service.ts` resolves the target working directory, reads worktree-scoped definitions, locks entries that the runtime cannot override for one session, and rejects the reserved `openducktor` name.

`SessionMcpService` runs on the runner, which reads the native MCP files. `session_mcp_options` is a runner command. The server resolves saved overrides with the `sessionMcp.resolveStrict` and `sessionMcp.resolveLenient` runner operations. It gives the launch plan and notices back to the runner in the inputs of `live.startSession`, `live.resumeSession`, `live.forkSession`, and `live.continueInterruptedTurn`.

- Fresh starts and dialog forks validate overrides strictly and fail when an override targets an unknown or locked server. Quick forks at a message and session resumes resolve overrides leniently, drop removed servers, and report skipped overrides in transient `mcpNotices` on live session snapshots.
- Claude applies per-session disables through flag-tier `settings.deniedMcpServers` and per-session enables of soft-disabled `.mcp.json` servers through SDK `mcpServers` over the `initialize` control channel, which requires Claude CLI 2.1.332 or newer so secrets never appear in CLI arguments. Enabling a server in Agent assets clears both `disabledMcpjsonServers` and legacy `deniedMcpServers`.
- For Codex, send per-session overrides and the managed servers in one nested `mcp_servers` table. This keeps dotted server names intact. Codex applies keys in an unspecified order. A table and a dotted key below it in the same request can overwrite each other. Managed policy layers, untrusted projects, and plugin entries stay locked.
- OpenCode installs per-session deny rules in a dedicated `"mcp"` permission span so disabled servers hide their tools for that session while keeping sibling servers visible. Enabling a globally disabled server connects it for that folder through a reference-counted activation registry in `packages/adapters-opencode-sdk/src/opencode-mcp-activations.ts` and disconnects it when the last activating session ends or releases.
- Antigravity exposes no ACP option to override MCP servers per session, so all entries stay locked and `supportsMcpStatus` stays `false`. OpenDucktor never edits `~/.gemini/config/mcp_config.json` during session start or inspection.

### Workflow prompts

The built-in prompt templates live in [spec-plan-build/prompt-templates.ts](../packages/workflows/src/builtin/spec-plan-build/prompt-templates.ts) and [roles/prompt-templates.ts](../packages/workflows/src/builtin/roles/prompt-templates.ts). System prompts define role responsibilities, workflow rules, and completion. Kickoff prompts request the current task's artifact. Keep detailed role and writing instructions in the templates.

For each changed template, set `builtinVersion` to the target branch's version plus one. Increment it only once per PR, even when later commits revise the prompt.

Existing custom overrides remain active. A new built-in version does not replace custom text. Settings marks an override that is on and older than the built-in version as Outdated. The notice lets the user view the built-in text, keep the override, or remove it. Append instructions keep built-in updates, so prefer them to overrides. Update artifact reads to use `odt_read_task` for metadata, then `odt_read_task_artifacts` with `codes` for content. Update workflow saves to use `odt_set_task_artifact` with a workflow code and complete Markdown text directly in `content`. See the [artifact tool contract](external-mcp.md#read-and-manage-task-artifacts) for required fields and role access.

### Permissions and pending input

Each role of the task workflow lists its canonical `odt_*` tools. Adapters read the tools and workspace access of a session role through the `WorkflowRolePolicyResolver`, with the session scope and the `externalSessionId` of the session. Use `null` only while a start or fork has no runtime identity yet. Each live session keeps the policy that it started with, so a role save applies only to sessions that start after it. The runtime descriptor in `packages/contracts` maps the canonical tools to native aliases and lists native tools blocked for read-only roles. Adapters classify native tools and apply native permissions.

Inherit native permissions and sandbox settings. Add session hooks through SDK options. Let unclassified tools use the native approval path. Shared code does not edit user settings or parse shell commands.

A persistent approval must show its native scope and rules. Use `Allow for project` for a project grant, and offer it only when the native request supplies rules to save. Show when rejection can cancel other pending requests.

OpenCode can remove an interrupted permission request without sending `permission.replied`. When `session.tool.failed` reports `aborted`, close only the unanswered request for that tool call. A turn interruption alone cannot confirm a failed stop of the session or its descendants.

#### Automatic denials

A policy can deny a tool call without a prompt. The adapter then sets `denial` on every emission of the tool part and keeps `status: "error"`. The client shows a blocked row with the source and the reason instead of a failed tool.

| `denial.source` | Runtime signal | Allow |
|---|---|---|
| `auto_mode` | Claude `permission_denied` with `decision_reason_type: "classifier"`, or history `toolDenialKind: "automode-blocked"` | Main live session only, except `decision_reason_code: "auto_mode_reissue_asked"` |
| `permission_settings` | Claude `permission_denied` from a rule, mode, or background agent; Claude history `permission-rule`; OpenCode `permission.rejected` with no `permission.asked` | No |
| `auto_review` | Codex `item/autoApprovalReview/completed` with `status: "denied"` | Threads that accept direct input, except `requestPermissions` |
| `auto_review_timeout` | Codex review with `status: "timedOut"` | No |
| `read_only_role` | A host reject for a read-only role, marked by `ApprovalReplyOptions.denialSource` | No |

Claude Code 2.1.352 sends `decision_reason_code: "auto_mode_reissue_asked"` when a hook or Claude Code changed the input of a call after the auto mode review. The retried call gets the same change and auto mode refuses it again, so this denial offers no Allow.

A user reject in an approval prompt never sets `denial`. Claude Agent SDK 0.3.319 sends no live signal for a PreToolUse hook deny or a path-scoped file rule deny, so such a call shows as a plain failed tool until a history load. Do not guess a denial from error text.

Only the Claude and Codex adapters add `deniedActions` entries to live snapshots. An `available` entry is the only signal that shows Allow. The adapter implements `allowDeniedAction`, moves the entry through `sending` to `allowed`, and drops all entries when the session stops taking input. Claude sends a hidden user consent for the exact call, as Claude Code does: a shell call names its command, and another call names its tool and input as compact JSON. Like Claude Code, Claude offers no Allow when that JSON is longer than 4096 characters. The consent keeps the human origin with `client_composed: true`, because the CLI tells the model that a synthetic message does not come from the user. History hides it by its exact text. Codex sends `thread/approveGuardianDeniedAction` and starts one follow-up turn when the thread is idle. The runtime checks the retry again, so Allow bypasses no rule.

A Codex `execve`, terminal input, network, or permission request review gets its own row with the call ID `auto-review:<reviewId>`, because it does not deny a whole tool item, and Codex creates no tool item for a network or permission request. A Codex permission prompt that the host rejects for the read-only role also gets its own row, after Codex accepts the reply. Codex also declines the command of a denied `execve` review, so that command row shows the denial without Allow. Denial state lives in host memory only. The host keeps the last denied tool part of each live call and adds it to history reads, because Codex and OpenCode history does not keep denials.

Show question cancellation only when the request has `canCancel: true`. The native adapter sets this flag only when it can cancel that request. Keep the flag through live snapshots and frontend conversion.

Do not block Bash only because a role is read-only. Spec, Planner, and QA need it for search and checks.

OpenDucktor request IDs are opaque handles. Keep native reply IDs inside the adapter. A child owns its approvals and questions. The parent can show that the child needs input, but the child transcript must also show and resolve it.

### Optional feature rules

| Feature | Rule |
|---|---|
| Todos | Live events and history build the same todo list and tool name. |
| Generated images | Map native items to `image_generation` in live events and history. Keep generation outcome separate from preview availability. |
| Subagents | Parent and child keep the description, mode, ID, transcript, pending input, and final state. |
| Queued messages | One user-message ID keeps queued state live and in history. |
| Compaction | Map requested, started, completed, and failed states without showing synthetic control messages. |

### Queue and steering

The host owns the message queue. A runtime is eligible when its adapter can refuse a new turn while native work runs. Steering is optional.

| Mode | Adapter rule |
|---|---|
| `new_turn` | Start a turn. Throw `AgentSessionTurnActiveError` while native work runs. |
| `steer` | Add the message to the running turn. Refuse when no eligible turn runs. Keep that turn's model and settings. |

- Return the accepted message only after the runtime admits it.
- Throw `AgentSessionMessageRefusedError` when the runtime refuses the message.
- Throw `AgentSessionMessageAcceptanceUnknownError` when the request left the host and no conclusive answer came back. Give it the message ID that the live `user_message` of that message will carry.
- Copy the `submissionId` of the send input to the accepted message and to its live `user_message` events.
- Set `turnOutcome` on the `session_idle` event that ends a turn. Leave it empty on an idle status that ends no turn, because only a `completed` outcome sends the next queued message.
- When a turn completes but the runtime reports actions that did not run, keep `turnOutcome: "completed"` and set `warning` with a `title` and a `message` on the `session_turn_finished` event of that turn. The client shows a warning notice after the reply and offers no Resume. Claude Code 2.1.352 marks such a result `is_error: true`, with only errors that end with `[auto_mode_unchecked]`, so the Claude adapter sets `warning` for it.
- Map the adapter errors at the runtime boundary with `toAgentSessionSendError`.
- Never send a slash command as a steer.
- The host chooses `new_turn` for an idle session or unavailable steering before dispatch. An issued steer cannot become a new-turn retry.

| Runtime | New turn | Steer | Admission | Turn outcome |
|---|---|---|---|---|
| Codex | `turn/start` | `turn/steer` with `expectedTurnId` | Request answer | `turn/completed` |
| OpenCode | `session.prompt` with `delivery: "queue"` | `session.prompt` with `delivery: "steer"` | Request answer | `session.execution.*` events |
| Claude | SDK user message | SDK user message with priority `now` | `command_lifecycle` frame or replay echo | SDK result |
| Antigravity | `session/prompt` | A second `session/prompt` while the first is open | First turn content, request, or prompt answer | Answer of the last open prompt |

Antigravity sends no echo of the user message. When the adapter writes `session/prompt`, it publishes the message with state `pending` and no `submissionId`, and a snapshot that shows the running turn. A `pending` message is live display only: the queue, the operation owner, the Workspace Session title and activity, and usage-limit tracking ignore it, it never enters the transcript, and history does not list it. The contract refuses a `pending` message with a `submissionId` and a `pending` accepted receipt. The busy status waits for admission, so a refused prompt saves no session activity. Its ID is the ID that admission will most likely give. At admission the adapter adds the message to the transcript and publishes it with state `read` and the `submissionId`, which replaces the pending row, or retracts the pending row when the IDs differ. Turn content or a runtime request admits the oldest prompt that has no answer, and a prompt answer admits its own prompt. A refused message changes no turn index, gets a `transcript_retracted` event, and stays in the host queue. When no prompt of the turn was admitted, the snapshot returns to idle with no idle event. With an unknown delivery, the pending row stays in the live view. A history merge keeps the later state of a user message, so older history never turns a `read` message back to `pending` or `queued`. A steer makes Antigravity answer the earlier prompt at once with `end_turn`, and the turn content that follows admits the steer. ACP has no expected-turn guard, so a steer that arrives just after the turn ends starts a new turn, or Antigravity refuses it. When Antigravity refuses a steer after an earlier prompt answered, the turn ends with the outcome and reason of the last earlier answer. A prompt error after admission counts as a failed answer, so the turn ends as failed with a `turn_error`.

### Background tasks

An agent can start work that continues after its reply ends: a background shell command, a background subagent, or a background terminal. The session stays busy while this work runs.

- The live snapshot lists the running background tasks of the session and of its descendant sessions in `backgroundTasks`, oldest first. No field means no task runs.
- `backgroundResultPending` is set when a task ended but its result has not reached the agent yet. It stays until the runtime confirms delivery or its process ends.
- `taskId` is an opaque adapter handle for one run of a task, unique in the root session tree. A task that runs again, such as a resumed Claude task or a continued OpenCode subagent, gets a new handle, so a stale Stop cannot reach the new run. Keep native IDs inside the adapter.
- A task that the runtime cannot stop has `stop.allowed: false` and the reason that the client shows.
- Only tasks that the current adapter observed live count. Tasks of an earlier runtime process never show.
- Adapters report task changes from their live stream only. Do not poll or read a task list.
- The OpenCode and Codex adapters keep their background work in `BackgroundWorkLedger` of `packages/core`. It owns the wait, loss, release, and Stop round rules below. The adapters add only native parsing and protocol steps.
- A task-end notice can arrive before its start. The adapter keeps it, and a late start makes its undelivered result pending without adding a running task.
- A call card shows the result of its task from the notice of OpenCode, also while the notice waits in the session inbox. A history read lists the inbox with the messages for this reason.
- When an adapter cannot read a background task item of a known source, it sets `statusUnavailableReason` on the session. Later idle or status events do not clear it, because they cannot prove which tasks run. A release of the session or the runtime clears it.
- When OpenDucktor releases a session with unresolved work, the nearest observed ancestor loses tracking of it. Unresolved work is a running task, an undelivered task result, or a tracking loss that the session already holds. The ancestor tree shows `statusUnavailableReason` with the reasons, and every Stop on that tree fails with them until the ancestor or the runtime is released. A root release or a runtime end drops the loss with the tree.
- Stop reports success only on proof that each task it observed ended. A stop error for one task is ignored only after a confirmed end of that task.

`isAgentSessionWaitingOnBackground` in `packages/core` is the one rule for the Background style. It holds when the status is current, `activity` is `running`, `foregroundTurnActive` is `false`, no active goal drives the work, and a task runs or a result is pending. The session stays Running everywhere: `activity` stays `running`, so archive consent, release guards, Stop session, and every client count, group, and rank treat it as running. Only its style changes.

#### Turn protocol

- A reply that ends with no background work emits `session_idle` with `turnOutcome`.
- A reply that ends while background work remains emits `session_turn_finished` with the same `turnOutcome`. The snapshot keeps `activity: "running"` with `foregroundTurnActive: false`.
- While background work remains, the adapter emits no idle signal: no `session_idle` and no idle `session_status`. Both end the client state and send the "agent finished" notification.
- When the last task ends and no result is pending, the adapter emits `session_idle` without `turnOutcome`. The notification then fires once.
- A new reply, from the user or from a task result, sets `foregroundTurnActive: true`. New-turn admission reads only the foreground turn, so a Background session accepts `new_turn` at once.

| Runtime | Task start | Task end | Result delivered | Stop one task |
|---|---|---|---|---|
| Claude | Registered nonambient background run | Terminal `task_updated`, `task_notification`, or snapshot removal | Later native Idle or process exit | `query.stopTask(task_id)` |
| OpenCode | Running `shell` tool with `shellID`; running `subagent` tool with child `sessionID` | `shell` or `subagent` notice in the session inbox | `session.inbox.delivered` | `shell.remove`; `session.interrupt` on the child |
| Codex | `commandExecution` still `inProgress` at its `turn/completed` | Late `item/completed` of that item | No pending state | `thread/backgroundTerminals/terminate`, Codex `0.140.0` or later |
| Antigravity | `run_command` call that is not a daemon and still runs at the `end_turn` answer of its prompt | Late `tool_call_update` with `completed` or `failed` | No pending state | Not supported |

#### Stop one task

The `agent_session_background_task_stop` command calls `stopBackgroundTask` on the control adapter of the session.

- The adapter looks up `taskId` only in the session tree of the ref. A task that does not run there gives success with no runtime call.
- The adapter resolves when the runtime accepts the stop. The task leaves the snapshot when the runtime reports its end.
- A native failure while the task still runs fails with a typed `HostError` and the runtime reason. A failure for a task that already ended gives success. The host does not retry.
- Claude: a run that ends as `stopped` or `killed` after the host requested its stop adds no pending delivery. The session therefore leaves the Background state without a later native Idle.
- Codex below `0.140.0`, or with an unknown version, reports `stop.allowed: false`.
- Antigravity has no ACP call that stops one command, so its tasks report `stop.allowed: false`.
- OpenCode: `shell.remove` ends an agent background shell as `error`, delivers its notice to the session inbox, and wakes the session, so the agent replies. `shell.remove` has no option that skips the notice or the wake, so OpenDucktor keeps this runtime behavior.
- Codex: a command that waited for an approval or an auto-review starts with no `processId`, and Codex sends no later start with it. Stop then reads `thread/backgroundTerminals/list` of the thread once and takes the `processId` of the item. A command that the list does not show fails the stop.

#### Stop session

- Claude closes the query. The process exit ends all tasks.
- OpenCode root `session.interrupt` does not cancel background jobs. Stop session starts watching the tree before it interrupts the root. It stops each task of the tree, and interrupts each session that takes a task notice, also a session that took one before Stop began, then waits for the end event of that execution. An undelivered notice wakes its session, so Stop session cancels it and waits for its `delivered` or `cancelled` event. It queues each cancelled result again with `session.synthetic` and `resume: false`, so OpenCode delivers the result with the next input of the session and the agent learns how its task ended. OpenCode records only the delivery time of a notice, so the copy keeps the time of the original notice in `metadata.openducktor.endedAt`. OpenCode delivers all waiting steers in one step, but a queued input after them in a step of its own. The next input to the idle session therefore goes out as a steer, so the agent reads the kept result and the new input together. Stop session then checks the tree again. Tasks that started during cleanup are stopped in the next round, for at most 3 rounds. A tree that does not settle fails Stop session and keeps its tasks listed. An unreadable task item fails the cleanup waits of its session with the reason, and Stop session fails while any session of the tree has lost its task tracking.
- Codex answers `turn/interrupt` just before it sends `turn/completed`. Stop session waits for that `turn/completed`, for at most 10 seconds, so the session does not show Running after a confirmed Stop.
- Codex `turn/interrupt` keeps background terminals. Stop session sends `thread/backgroundTerminals/clean` for each thread of the tree with a running command. `clean` returns before the processes exit, so Stop session watches, from before `clean`, for the late `item/completed` of each command. It then checks the tree again, in the order of the runtime events, and cleans commands that started meanwhile, for at most 3 rounds. The last check runs on the runtime event queue. Stop keeps the thread and its permission binding open. A release, an unreadable event of the thread, no confirmation within 10 seconds, or a tree that does not settle fails Stop session, and the unconfirmed terminals stay listed.
- Codex emits session Idle only when the current foreground turn and all background terminals have ended. A `turn/completed` of an older turn does not end a newer turn.
- Antigravity `session/cancel` stops the background commands of the session, also when no prompt runs. Stop session sends it and waits for the `failed` update of each command.
- Antigravity keeps a prompt open until its commands end, unless the agent marked a command as a daemon. A prompt can still end while a command runs. When that command ends, Antigravity wakes the agent and sends its work as session updates with no open prompt. ACP gives no signal for the end of that work, so the session shows Idle once the last command ended.
- A failed step fails Stop session with the runtime reason. The tasks that still run stay in the list, so the session does not show Idle.

### Composer predictions

After a completed turn, an empty composer can show the predicted next prompt of the user. The runner owns the rules in `composer-predictions.ts`. Adapters only report raw text.

| Runtime | Source | Setting change |
|---|---|---|
| Claude | SDK `promptSuggestions` on each live launch, and the `prompt_suggestion` message after `result` | Applies to queries that start after it |
| Codex | One ephemeral `thread/sample` after an idle completed turn, CLI 0.165.0 or later | Applies at once |
| Antigravity | Client capability `session.promptSuggestions` at `initialize`, and `prompt_suggestions_update` | Needs a restart of the runtime |
| OpenCode | One transient `session.generate` after an idle completed turn, V2 server | Applies at once |

- A push runtime sends a `composer_prediction` change with the text, or `null` to withdraw it. The live state takes the change and never publishes it as an envelope.
- A request runtime implements `predictNextPrompt` on its live adapter. The runner calls it once per completed turn, with the setting on, on the first `session_idle` after that turn. When the turn leaves background work, that is the idle event after the work ends. It runs one request per session at a time, skips a queued request of an older turn, and does not cancel a running request when a newer turn starts. A request times out with no log line after 15 seconds so later turns can run. A time-out or the runner stop interrupts a running request, and an adapter can abort its in-flight call on interruption.
- A turn can get a prediction only when an accepted live user message with no sender note and no origin started it, the turn completed, the session has no parent, and its goal is not active. Restored history never creates a prediction.
- The runner trims the text and drops a text with no letter or number, a text that starts with `[OpenDucktor:`, a whole text in parentheses or brackets such as the `(no output)` of an empty Codex command result, and a copy of a user message of the turn that had attachments.
- The runner keeps a text only while its turn is still the latest completed turn. A new turn, which a new user message or a new execution episode starts, a Stop, a fork, a turn continuation, a release, the end of the session, and the setting turning off clear the prediction. A reattach keeps it, so a client that opens the session again still shows it.
- A failed request writes a log line. It shows no error and starts no other request.
- Claude keeps its own suppressions: the first turn, API errors, plan mode, usage limits, and user opt-outs.
- The Antigravity adapter ignores `prompt_suggestions_update` during history replay. While a prompt is open, it keeps the latest selection and reports it after the turn ends. It selects the first suggestion that has only text blocks.

## Move native sessions

Only enable `sessionLifecycle.sessionTransfer` when the runtime can export a complete conversation and import it in another directory with the same identity. Test the actual version on both runners. One unsupported native session blocks the whole task or chat.

OpenCode supports this operation from `2.6.7` through its [experimental session API](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/session/transfer.ts). The adapter checks the unsanitized export against native history, imports parents before children and reads back the new directory, history and current model. A replacement model applies only to future turns. OpenCode stores goals outside the session export. Finish or clear a paused goal before you move the session. Claude, Codex and Antigravity do not advertise this capability.

## Import existing runtime sessions

Implement `RuntimeSessionImportPort` to scan existing root conversations in bounded batches. Keep native cursors inside the adapter. Scanning must not read a transcript, send a prompt, or add a session to live state.

`inspectSession` must check the exact source and keep its original ID, directory, and available settings. It returns a `RuntimeSessionImportSource`. The host saves the workspace association before it calls `attach` on that source. The adapter must not retain a live resource before the save. A failed attach must leave the saved association available for retry. `attach` must register the session with the `sessionScope` of the request, so later reads with that scope match.

Only an explicit import can claim a native root. The host checks repository or registered-worktree scope and existing task or workspace ownership. The adapter must not create, fork, or move the source conversation. It must report native access failures instead of substituting another session.

## Code map

| Part | Path |
|---|---|
| Schemas | `packages/contracts/src/agent-runtime-schemas.ts`, `packages/contracts/src/agent-engine-schemas.ts` |
| Live-session port | `packages/host/src/ports/agent-session-live-adapter-port.ts` |
| Live-session adapters | `packages/host/src/adapters/agent-sessions` |
| Background work tracker and Stop rounds | `packages/core/src/services/background-work-ledger.ts` |
| Runtime orchestration | `packages/runtime-orchestration/src` |
| Runtime drivers | `packages/host/src/adapters/runtimes/runtime-drivers.ts` |
| Native adapters | `packages/adapters-opencode-sdk/src`, `packages/adapters-codex-app-server/src`, `packages/host/src/adapters/claude`, `packages/host/src/adapters/antigravity` |

## Antigravity

The Antigravity adapter speaks ACP v1 through the official `@agentclientprotocol/sdk` `/unstable` entrypoint. One shared `agy acp` process serves every session. The runtime start requires CLI 1.5.14 or later and the system prompt extension that [ADR 0014](adr/0014-run-antigravity-as-an-acp-workflow-runtime.md) describes.

| Area | Rule |
|---|---|
| Opt-in | `enableOnDiscovery` is `false`, so Antigravity is off for new and existing installs. |
| Credentials | The `agy acp` and `agy models` processes receive `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`, `AGY_ACP_FORCE_FILE_STORAGE=1`, and an `SSH_CONNECTION` value when none is set, plus no OpenDucktor MCP binding variables. These variables force file token storage on current and older 1.5 CLI versions. The CLI mirrors keyring tokens to its file token and saves the file token for a sign-in over SSH, so the host reads the token without an SSH session. |
| Start | The `initialize` answer must use ACP protocol version 1. An authentication error tells the user to sign in with `agy`. A closed ACP connection ends the runtime through the runtime exit path, also when the process still runs. |
| Models | `agy models` with the effective executable path. The catalog keeps every model of the account, because the ACP server offers the same models to the session. ACP offers a thinking level only for models that list one. The adapter groups lines that differ only in a last `-low`, `-medium`, `-high`, `-xhigh`, or `-max` segment into one model with thinking levels as variants. |
| Model choice | `session/set_config_option` for `model`, then for `thought_level` when the selection has a variant. A refused value fails the operation with the runtime reason. A rollback to no selection sets the native model and level of the opened session. When a write fails after an earlier write of the change, the adapter sets the earlier native values again and checks the values that Antigravity reports. If it cannot restore them, also when Antigravity reported no earlier values, the session refuses messages until a model change succeeds. A reopened session stays in setup until its saved model applies. |
| Slash commands | The adapter keeps the last command list of each session and publishes it at the end of `session/new` or `session/load`. The runtime catalog is keyed by directory, so a directory shows the newest list of a live session in it. A released session leaves no list. The native `/compact` is the OpenDucktor compaction, and the composer runs `/goal` as OpenDucktor goal mode because the descriptor declares goals. Both reach the runtime as prompts. The list leaves out `/swarm`: its workers run in their own conversations, which only the Swarm pane of Antigravity shows, and a swarm uses quota fast. A name that is not a documented core command is a skill. |
| Item IDs | The session ID, the turn index (the count of user messages, steers included), and the item index in the turn. Tool items use the native `toolCallId`. Live updates and the `session/load` replay give the same IDs. |
| Stop | `session/cancel` for the exact session. Pending approvals get `cancelled`, and pending questions get `cancel`. Stop fails with the reason when the turn does not end within 10 seconds. The `session_idle` of a stopped turn carries an `interruption`, and the held history keeps the same notice. |
| Approvals | Calls of the managed `openducktor` server pass without a prompt. A read-only role refuses ACP tool kinds `edit`, `delete`, and `move`. Every other request waits for the user with `allow_once` and `reject_once`. |
| Session mode | The `antigravity` runtime setting holds a default `mode` and role overrides: `default`, `accept-edits`, `auto`, or `bypass-permissions`, and `auto` when nothing is saved. `bypass-permissions` is not an Antigravity mode: the session runs in `auto`, and the adapter approves each permission request that Antigravity still sends. Questions still go to the user. `plan` is not a choice, because it changes how the agent works. The host reads the setting when a session starts or opens again. A read-only role always runs in the native `default` mode, so Antigravity asks before each action: the adapter refuses file edits, deletes, and moves, and approves the other requests when the setting is `auto` or `bypass-permissions`. In another native mode, Antigravity would approve file changes itself, and the read-only refusal would never run. The adapter sets the mode with `session/set_config_option` for `mode` after `session/new` or `session/load`, before the session opens. A session whose config options do not offer the mode fails to open. A session that reported no config options gets the write, and the answer of Antigravity decides. Text generations set no mode, because they refuse every tool. |
| Questions | Each `elicitation/create` form becomes one question request. `qN` fields are questions, and `qN_other` is the custom answer of `qN`. Cancel Question sends `cancel`. |
| Reopen | `session/list` must hold the exact session in the saved directory. `session/load` then replays the transcript with the managed MCP server and the current instructions. A missing session or another directory fails the open. |
| History | A held session returns its live projection. Any other session is loaded with no MCP servers and no instructions, then closed. One gate for each session ID orders loads, attaches, history reads, and releases. |
| Titles | ACP has no rename, so the `sessionTitleSync` host trait is `none` and sessions keep their native title. |
| Process exit | Every live turn ends with a failure notice, and pending input is rejected. Saved records stay. |
