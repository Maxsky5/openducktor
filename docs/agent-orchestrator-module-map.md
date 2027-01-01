# Agent orchestrator module map

Use this map before you change `packages/frontend-core/src/sessions/agent-orchestrator`, a task session flow, or session navigation.

Short paths that start with `events/`, `handlers/`, `history/`, `hooks/`, `runtime/`, `session-read-model/`, `support/`, or `transcript/` are under `packages/frontend-core/src/sessions/agent-orchestrator`. Other paths without a package prefix are under `packages/frontend/src`. The frontend core owns session behavior and receives its host, query client, feedback port, and drafts from the `ClientConnection`. The frontend owns presentation and provider composition.

The host owns live session truth for task and workspace sessions. SQLite owns their durable records. The renderer holds one projection of those sources. History loads only for an open transcript that needs a baseline or missed live events.

Pass primitive identity through these modules. Use `workspaceRepoPath` for repository session state. Pass `workspaceId` only to code that reads repository config. Do not pass `ActiveWorkspace` into transcript, action, or read-model modules.

## Session store

Files: `packages/frontend-core/src/sessions/agent-sessions-store.ts`, `packages/frontend-core/src/sessions/workspace-agent-sessions.ts`, `packages/frontend-core/src/app-state/providers/agent-studio-state-provider.ts`, and `hooks/use-orchestrator-session-state.ts`.

Owns the per-repository `AgentSessionState` collections, derived summaries, activity snapshot, and React notifications. `AgentStudioStateProvider` mounts one controller for each open workspace in `WorkspaceScopeContext`. Each controller keeps its own collection, read model, history loaders, turn state, and faults. Closing or removing the workspace unmounts that controller and releases its collection and queue projection.

Rules:

- The store is the renderer projection of the latest host snapshot and ordered changes. It is not the source of runtime activity, pending input, context, or routes.
- `useAgentOrchestratorOperations` owns the commit that writes the store and, when needed, durable records.
- A repository refresh commits through this store once. Do not add a second session collection.
- The store keeps the `policyNotice` and `launchFailure` of each live snapshot. It puts them back into the session messages after each commit. It inserts a launch failure in timestamp order.
- Show a refused send when it occurs. A snapshot can confirm the refusal of a pending submission. Do not give an old refusal a new timestamp when the session opens. Keep uncertain outcomes and failures after acceptance visible.
- Read one selected session through the store reader. Do not request a full collection only to prepare or load one session.
- Pass summaries to render code as snapshots. Do not build a mutable mirror.
- Each store is bound to one repository for its lifetime. The registry owns workspace retention and removal.
- Context reads and writes use a view bound to the selected repository. A workspace switch selects another mounted controller. It does not rebuild a collection, restart observation, clear faults or turn state, or mark history stale.
- Background launch results use `getWorkspaceStore` to write to their open workspace. A closed workspace has no store and cannot receive a late launch projection. Task-record removal reaches the named workspace, including an inactive one.
- The transcript cache keeper uses `getSessionSource` to read each retained session and its collection lifetime from any open workspace. The cache keeps its 24-entry bound, complete session identity, thinking-preference keys, and cancellation rules. Rendered entries and pending builds use the collection lifetime as well as message revisions. Closing a workspace removes its rendered entries. A late build cannot write into a replacement collection.
- An unfinished history read continues while its workspace stays open. Closing the workspace invalidates the controller lifetime, so a late read cannot restore its collection.

## Activity state

Files: `packages/frontend-core/src/types/agent-session-activity.ts`, `packages/frontend-core/src/lib/agent-session-activity-state.ts`, and `packages/frontend-core/src/lib/agent-session-waiting-input.ts`.

Owns `waiting_input`, `starting`, `running`, `idle`, `stopped`, and `error`.

Pending questions or approvals take priority over raw starting, running, or idle status. Session navigation, Kanban, actions, and transcripts use this shared rule. Summaries contain `activityState` and pending counts. Full pending payloads remain on `AgentSessionState`.

The same activity snapshot exposes `pendingInputSessions` for every session with pending input, including workspace sessions and children. This count projection uses full session identity and keeps unchanged entries across transcript updates. Navigation summaries still include only their owned roots.

## Host live projection

Files: `session-read-model/agent-session-live-projection.ts`, `session-read-model/agent-session-workflow-records.ts`, `session-read-model/use-task-session-records.ts`, and `hooks/use-repo-session-read-model.ts`.

Owns durable record reads, root admission from durable records or explicit starts, host live attachment, the first snapshot, ordered changes, one collection commit, and parent-child pending-input links.

Rules:

- `WorkspaceActivityProvider` owns one live transport subscription for each online runner with a checkout of an open workspace. `packages/frontend-core/src/workspace-activity/workspace-session-live-source.ts` feeds its envelopes to both activity and the workspace session controller. It also keeps the existing list, Git, and history-coverage updates. Do not add another transport subscription or poll.
- A controller registers on that stream before it calls `agentSessionLiveAttach`. The host returns the repository snapshot to that caller only. The host-client attachment helper orders that snapshot and the changes received during the read. Switching workspaces needs no new attachment. An explicit read-model retry can attach again and restart a failed shared observation. Closing a workspace releases even an observation that is still opening.
- The shared source returns its stop callback at once. Disposal closes the old connection before a replacement opens, also while the old transport is still opening.
- Controllers belong to the checkout, not to one connection. When a runner gets a new instance, as after a host restart, the provider replaces the connection and the source moves each controller to it. The provider and the controllers can see the new instance in any order, because a render between a query update and its notification already reads the new runner list. A moved controller that had a snapshot gets the next one with `historyReplayGap`. A connection that closes without a replacement rejects the controllers that still wait for their first snapshot.
- A remote connection attaches again when an offline runner that refused the attach comes online. A standalone runner keeps its instance through a host restart, so the runner list alone does not always replace that stream.
- A streamed connection snapshot installs a new controller sequence bound, including when a host restart resets the sequence. It keeps `historyReplayGap` and drops buffered changes from the lost coverage. It replaces any pending initial read, so that read's later result or failure cannot replace recovered state. If the connection snapshot arrives during startup, no additional initial snapshot read is needed.
- The first attachment of a repository reads its durable roots and runtime sessions once. Later attachments from any browser use the live projection.
- A live snapshot cannot create a root. A root enters through an OpenDucktor start registration or a durable task or workspace session record.
- A live event can add a descendant only when its parent already exists in the collection.
- The session store keeps the newest snapshot of each live session, also when no root exists for it yet. Each store commit that adds a session that is not live applies its kept snapshot and places the descendants of that session. A commit that removes a session never brings it back from a kept snapshot. This sends no host request.
- A chat shows the activity that its runner reports while task records load or after they fail. If the live stream fails, the activity stays unknown until a new snapshot from that runner arrives. A task-record failure shows after the stream recovers. A retry or disconnect on one runner keeps the subscriptions and history of other runners available.
- On reload, the server checks the open workspace and its saved runner binding before it reads the session roots. It does not request checkout data from the runners for this check. Runtime adapters read only those roots and their verified descendants.
- Runtime state cannot prove task ownership. Only an explicit workflow start or durable task record can attach a session to a task.
- The browser and Electron use one host channel WebSocket for all host events.
- Each snapshot carries the host `sequence` of the last state change that it covers. Drop older `snapshot`, `session_upsert`, and `session_removed` envelopes. Deliver an older `task_session_records_updated` without its `liveSession`. Deliver transcript and other changes in stream order.
- A reconnect with complete replay keeps the collection and the loaded transcripts. A replay gap for the repository or a new host starts a new attachment.
- A later connection snapshot can follow missed `task_session_records_updated` envelopes. It makes the cached task session lists of its repository read again.
- Treat each later snapshot as a full collection reset.
- Commit a snapshot once so rows, activity, pending input, context, and counters use the same state.
- Per-task session-list queries own workflow records. Workspace session-list queries own repository records. Live observation starts without waiting for these reads. Each task list applies as soon as it is read, also while other lists load or after they fail. Only a read list can prove that a record disappeared. A workspace record failure blocks workspace session actions, not healthy task sessions.
- Use `session-read-model/agent-session-workflow-records.ts` to project durable ownership into the collection. The host workflow launch service resolves source records when it prepares a launch.

This owner does not load catalogs, file status, diff, selected history, or page navigation. It does not select a native runtime protocol.

## Transcript history

Files: `history/session-history-loader.ts`, `history/session-history-load-policy.ts`, `history/session-history-freshness.ts`, `history/use-selected-session-history-load.ts`, `history/active-session-history-keeper.ts`, and `packages/frontend-core/src/queries/agent-session-history.ts`.

Task sessions, workspace sessions, and dialogs for registered sessions share one history loader and one store transcript. Selection does not make loaded history stale. Live events keep the transcript current while its repository stream stays connected.

Each open workspace keeps its own attachment and transcript projection while another workspace is selected. Returning to that workspace uses its current history without another attachment. A connection snapshot checks history coverage against the observation epoch and session revision. A recorded change that a transcript misses, an observation failure, or a scoped runtime fault makes affected history stale. Cancel older query reads before an open transcript can refresh. Hidden sessions stay stale until opened. Do not reload every retained transcript after a gap.

A replay gap or unknown coverage makes loaded history `unverified`. It affects only the sessions of the runner that lost its stream. The snapshot of the same envelope settles it in `buildAgentSessionLiveCollection` with `settleUnverifiedSessionHistory`. For a workspace chat that the snapshot omits, `projectWorkspaceSessionRecord` settles it. The host gives a session a new execution episode each time it starts to work. The transcript stays `loaded` when the session did not work when coverage ended, does not work now, and keeps its execution episode and its pending input. Otherwise it is `stale`.

A remote connection that drops holds the live changes of each repository. When the host replay has every missed change of a repository, the transport delivers them in order without a new attachment, so loaded transcripts stay current. A replay gap or another host instance attaches again with `historyReplayGap`.

Mobile loses its live stream while the phone sleeps, so it sets `keepActiveTranscriptsCurrent` on `AgentStudioStateProvider`. On return, the app keeps previously loaded messages visible. It shows a refresh notice while it checks the history or a working session waits for replay. A live tail without loaded history still shows the loader. Session controls wait for the connection and the history check. Each open workspace then reads the history of its active sessions, which work or wait for input, and of the stale transcripts among its six most recent read ones.

The history keeper reads one session at a time when its runner and runtime are ready. A change to the task list or another runner keeps the current read and the list of attempted reads. The keeper does not retry a failed read. It reads a session again only after its history loaded and went stale again.

TanStack Query owns native history reads and their cancellation. The session store owns the merge with live messages. A late read cannot replace newer live text or tool results, restore removed responses or answered questions, or drop known tool timing. An unchanged merge keeps the message objects and transcript revision. Failed reads keep an actionable error and wait for a retry.

Unregistered external sessions and child transcripts keep their Query-owned read-only projection. They cannot create a registered session or replace its transcript.

`commitTranscriptActivity` applies transcript activity through the same collection commit before transcript assembly. It retains required pending-input links, including terminal child updates. It does not collect approval policy actions or reconcile workspace targets. Snapshots, session upserts or removals, and durable ownership updates retain those checks. Unchanged text deltas still reach transcript assembly.

## Host command ownership

Files: `packages/host/src/application/agent-sessions/agent-session-command-service.ts`, `agent-session-operation-policy.ts`, `task-workflow-session-policy.ts`, and `packages/host/src/application/workspaces/workspace-session-runtime-persistence.ts`.

One command module owns session control. Task and workspace policy adapters supply stored identity, prompts, validation, and persistence. They do not form separate live orchestrators.

- Hold the owner permit across fresh validation, native control, durable save, and recovery. Workflow commands use the existing task lifecycle guard. Workspace commands and archive share one per-session gate.
- Native event observation must not acquire a command permit. Native controls can wait for their live events to commit.
- Separate durable model save from event publication. The task-event module owns task publication rules. Composition only connects dependencies.
- Report a failure after message acceptance without sending the message again.
- Keep task start and workspace start as explicit durable operations. Generic native start or fork does not prove durable ownership.

`AgentSessionMessageAcceptedError` retains a validated native message, its exact session reference, and the failed host stage. All runtime control adapters preserve acceptance across later live updates. The shared live module also preserves acceptance when the runtime detaches before the send returns. The shared command uses the same error for a failed metadata save. The command owner reports these effects in the `session_operation` failure contract. A rejection or invalid native response does not prove acceptance.

`WorkspaceSessionStorePort.recordAcceptedMessage` validates and saves the generated title, monotonic `lastActivityAt`, and optional accepted model in one existing SQLite transaction. The workspace persistence policy publishes the returned record after commit. A publication failure cannot undo the save. Model-settings changes retain the stored `profileId`, including after compensation.

### Session fact journal

Files: `packages/host/src/application/agent-sessions/session-fact-producer.ts`, `agent-session-turn-recorder.ts`, `session-fact-consumer.ts`, `packages/host/src/infrastructure/runner-link/runner-session-journal.ts`, `server-session-journal.ts`, `packages/host/src/composition/node/runner/session-fact-runner-services.ts`, `packages/host/src/interface/runner-link/runner/session-fact-operation-handlers.ts`, and `packages/host/src/adapters/runner-link/server-side/remote-session-facts.ts`.

The runner records facts before live publication. A live publication waits for the local journal write. It can proceed without a server acknowledgement.

- `session-fact-producer.ts` reads the ordered live stream at the persistence hook of the live publisher. It tracks parent links, new input requests, status changes, and the latest final message, and keeps no transcript. It reports the activity of each root session, and the turn recorder reports each accepted message and each turn end. Only the first accepted input with visible text in a new root Workspace Session can carry bounded naming text.
- The runner stores each fact with its next cursor in `runner.sqlite`. It keeps unacknowledged facts across disconnects and restarts. [Runner protocol](remote-host-protocol.md#runner-protocol) gives the frame format.
- The server applies facts in order. `session-fact-consumer.ts` checks the runner before it reads session history and again in the transaction. `session-fact-commit.ts` commits the session and queue changes with the [server cursor](host-database.md#runner-registration-and-replay). The server then publishes updates, starts title jobs and acknowledges the cursor. A failed fact stops replay and keeps the runner in recovery.
- After a task activity save, the server publishes the committed session list through `task_session_records_updated`. A Workspace Session save uses its record update event.
- The send path still saves the accepted message and goal on the server after `live.sendUserMessage`, so the caller gets the typed failure. A later fact of the same message saves the same values.
- A history read waits until the server applied the facts that the runner journaled before the read.
- Embedded shutdown drains the journal. A standalone runner continues when its server stops and replays its pending facts on reconnect.

## Message queues

Files: `packages/host/src/application/agent-sessions/agent-message-delivery-service.ts`, `agent-message-send-outcome.ts`, `agent-message-queue-registry.ts`, `agent-message-queue-model.ts`, `agent-message-session-conditions.ts`, `queue-release-check.ts`, `agent-session-live-change-publisher.ts`, `packages/host/src/composition/node/server/node-message-delivery.ts`, `packages/frontend-core/src/sessions/agent-message-queues-store.ts`, `handlers/message-queue-actions.ts`, `packages/frontend-core/src/sessions/send/use-agent-chat-send.ts`, `packages/frontend-core/src/sessions/send/agent-chat-send-draft.ts`, `agent-chat-message-queue.tsx`, `agent-chat-queued-message-stack.tsx`, `agent-chat-queued-message-editor.tsx`, `packages/frontend-core/src/drafts/agent-chat-queued-message-drafts.ts`, `pages/agents/session-actions/use-agent-studio-send-target.ts`, and `packages/frontend-core/src/lib/use-async-activity-tracker.ts`.

The server owns each message queue, its order, its pause, and its automatic delivery. It saves each queue in the server database, as [Session message queues](host-database.md#session-message-queues) tells. `packages/host/src/interface/runner-link/server/runner-host-events.ts` checks the source of each event and forwards the events in order. The runner sends the live changes of one adapter batch in one host event batch. The queues read the changes of a batch at its end. A failed or interrupted turn pauses its queue with the earlier changes of its batch, before the server sends the failure to the clients. So a pause applies before a release of the same batch. The server fills the queues of each live snapshot. After a reconnect, `packages/host/src/application/runners/runner-recovery.ts` waits for journal replay, live events and attachment checks. It puts the runner online and releases queues only for sessions on the current connection. A queue update has no live sequence, because the runner owns that sequence. Its revision orders it. [Queue and steering](runtime-integration-guide.md#queue-and-steering) states the adapter contract. The renderer store only projects the queue snapshots of the host.

- A send goes to the end of the queue when the queue has messages or the adapter reports active work. Otherwise it starts a new turn.
- An explicit steer sends one message and does not change the queue. When steering is not available, it tries a new turn. An issued steer never turns into a new turn.
- A turn that completes on the current link releases the next message, for every kind of turn. The save that claims the message succeeds only while the saved queue is unchanged, so one host sends it. A pending question or approval blocks steering and automatic delivery.
- After a restart or a link loss, a queue waits until its session reattaches. The replayed facts tell how the last turn ended, and a replayed completion releases the next message like a live one. Without a completion, `queue-release-check.ts` compares the newest saved turn with the last user message in the native history. The queue delivers when that turn is complete. Otherwise it pauses with a visible reason, and Resume queue delivers it. A turn that no history message identifies, such as a compaction or a resumed turn, has no such proof.
- A release that fails pauses the queue with the cause. An unavailable runner only holds the queue, because its recovery releases it again.
- An interrupted or failed turn, an agent error, a stop, a failed steer, or a session that left its runtime pauses a queue that has messages. Only the user can resume it.
- A `turn_error` with `usageLimit` pauses the queue with the internal `usage_limit` cause. The first turn end after the failed turn of the stop decides the pause. A completed turn releases it, with the guards of Resume queue, and the next message goes out. A failed or interrupted turn, a stop, or another cause replaces it with an ordinary pause. This applies to the auto-resume and to a manual Resume.
- An uncertain send stays in `acceptance_unknown` until a committed acceptance matches its message ID or `submissionId` or the user confirms Dismiss. Dismiss removes the entry without sending it. The remaining queue stays paused. This entry blocks only its queue: the session operation owner keeps no lock for a submission that the queue holds.
- A queued message uses the session's accepted settings when delivery starts. Queued messages do not store a model choice.
- `agent-message-send-outcome.ts` classifies the result of each send once. Every queue path reads that outcome, and `settle` ends every send. If the runner disconnects before it can publish or retain the result, the queue still uses the original send outcome.
- After an edit removes the last attachment, the host commits the text, checks the saved references and removes unused copies from the runner.
- `agent-message-session-conditions.ts` reads running work, blocking input, and runtime loss from each published session, also from a refresh snapshot.
- `agent-session-live-change-publisher.ts` publishes adapter changes in order, in one host event batch. `server-message-queue-live.ts` gives the changes of each batch to the queues. The queues read each change that the renderer received, also when a later publication fails.
- `node-message-delivery.ts` runs automatic delivery in a fiber set. Host shutdown interrupts it before the runtimes stop.
- `AgentMessageQueuesStore.observe` applies the queue part of each live envelope. The read model calls it after the transcript step, so an accepted message and the removal of its queued card change in one render.
- `handlers/send-agent-message.ts` shows a send in one store update, before any request. A message for an idle session and a steer show in the transcript. A message for a busy session, or behind queued messages, shows in the queue through `AgentMessageQueuesStore.showSent`. The host still decides, and its answer corrects a wrong guess.
- `support/pending-user-message.ts` builds the shown row with a client `submissionId`. The report of the host takes the same row in place, so the row keeps its key, its element, and the local previews of its files. A host adapter must put the `submissionId` in each user message that it reports for a send. A `pending` message carries none, so `reportsUnconfirmedMessage` matches it with the steer of this client.
- `AgentMessageSendOptions.prepareParts` resolves the session links and uploads the files after the message shows. A send that cannot start withdraws the row, restores the earlier activity, and gives the draft back to the composer.
- `support/waiting-sends.ts` keeps the shown messages of each session that did not go to the host yet. They leave in the order of the user, also when one of them fails. A model change waits for the direct sends before it. Stop takes back every waiting message.
- `StagedFiles` of the connection copies device files to a runner and remembers the device file of each copy. A preview uses that file first, so a sent picture stays when the host reports its message. An OpenCode attachment has the content in `path` and the path of the copy in `stagedPath`.
- A message that comes back goes before the text that the user wrote after it. `joinComposerDrafts` joins them, and the caret keeps its place. The rule is the same for a failed send and a canceled send, also when the user closed the composer and opened it again.
- When the reply of a send is lost, the live stream can already have its result. `AgentSessionsStore.getSubmissionOutcome` gives that result, and the send settles with it. Without a result, the row stays (`delivery: "uncertain"`). A final refusal marks the row as Not sent and keeps the reason, so the user can copy the text. The app does not send it again.
- An unread message gets its violet look only after a wait of 1200 ms, because most agents read it at once.
- A runtime can report a message before the host reports its turn. `awaitedTurnAfterEpisodeId` marks that gap, so the Resume notice does not show in it. A send records the turn before it, because Codex reports the new turn before the message.
- `agent-chat-queued-message-stack.tsx` stacks the queued messages on the top edge of the composer, newest in front. Two older cards show behind it. A short hover or keyboard focus fans the stack out over the transcript. The card under the pointer, or with keyboard focus, shows its actions.
- A closed stack shows the start of the front message on one line. An open stack shows every message in full, with its attachments. A long message scrolls inside its card.
- `agent-chat-user-message-reference-chip.tsx` owns the reference kinds of a user message and their chips. The transcript and the queue both use it, so a new reference kind needs one display change there. The queue shows the chips at a compact size.
- An edit lifts its message out of the stack into an edit card below the stack. The edit card uses the composer surface and controls. Enter saves the edit, and Escape cancels it. The composer shows a paused queue at its top, with the Resume button.
- The unsaved edit of a queued message stays in the memory of its host connection (`connection.drafts.queuedMessageEdits`), keyed by session and `editId`. Save, Cancel, and Remove clear it.
- By default, Enter and Send use ordinary delivery. Command+Enter on macOS or Control+Enter on Windows and Linux steers. The global Settings > Sessions switch, "Steer messages by default", swaps these actions after a successful save. Task and workspace sessions use the saved choice without a restart. While ordinary delivery goes to the queue, the placeholder adds the current keys after the reference keys. A blocked steer keeps the draft and shows its reason.
- A confirmed settings save publishes its parsed `chat` section into the existing settings query before the canonical refresh. A failed refresh keeps that choice and shows the error. Until the first successful settings read, new-message submission stays blocked. Stop, pending input, and explicit queue actions keep their existing rules.
- The config remains version `4`. Valid older `chat` settings default `steerMessagesByDefault` to `false`. A config written by this version includes the field. An older app with a strict `chat` schema can reject that config during a downgrade.
- `useAgentChatSend` sends the messages of task and workspace sessions. It owns the queue panel, the steering availability, the running turn model, the busy-send rule, the first message of a new session, the attachment check, and the send mode.
- Each session kind gives `useAgentChatSend` one memoized `AgentChatSendTarget`. The target checks the prepared session, and it can show a failure in the chat instead of in the composer. `useChatSessionPreparation` creates or reattaches the selected session before enabling Send.
- A prepared session takes several sends at once, because the host queues them. A send does not disable or lock any part of the composer. `useInFlightWork` counts the sends without a render.
- `chat-starts.ts` keeps each running session start on the connection, by the key of its chat: the first message, the model of the send, and the model of the next message. Workspace drafts, task chats, and the mobile app read it, so a view that opens again during the start shows the same state. A chat with a running start refuses another first message.
- `pendingFirstMessage` is the first message of a chat without a session. `ChatStarts` has it while the start runs, and the view then keeps it until the transcript of the new session has the message. The composer stays open during the start, and only Send waits. The text that the user writes meanwhile goes to the new session, with the focus and the caret. `AgentChatDraftStore.move` gives the draft to the session in the launch, also after the draft view closes. `openMemoryDraft` names the draft of a task chat without a session, for each task and role. This draft stays in memory, and its launch moves it in the same way, so it reaches the session also when the user looks at another role or closes the page. When the page opens the new session before the launch answers, `useAgentStudioSendTarget` moves the draft at that time. The message shows with errors and their actions, and it takes the place of loaders only.
- A session start changes the session lists and the task page. Session list queries keep the object of each unchanged record by its key (`shareRecords`), and `applyLaunchedWorkspaceSession` keeps a newer record that the live stream already gave. So only the rows and the views of the new session render.
- `sessionNameText` and `shortenWorkspaceSessionTitle` in `packages/contracts` give the title of a first message. The host and the clients use them, so the title stays when the session opens.
- A start keeps the model of its send. The picker then sets the model of the next message, on the same runtime profile. The session takes it, and `whenSessionStarted` holds the change until the first message is with the runtime.
- The inline startup card shows one line while a start runs, and the active step is in that line. It opens by itself only for a warning or a failure. `isExpected` keeps its place before the attempt exists, so the message below it never moves.
- `resolveRuntimeSteeringAvailability` in core owns the steering rule. The host enforces it, and the renderer uses the same reason to block a steer early.
- The host checks steer content with `steeringPartsBlockedReason` before it dispatches a steer, so runtime adapters do not check it again. The composer uses `draftSteerBlockedReason` and the queue card uses `queuedMessageSteerBlockedReason`. Both check the runtime steering limit first, then the content.
- `findRunningTurnModelEntry` reads the model of the running turn from the latest user message that reports a model.

## Session goals

Files: `packages/core/src/services/agent-session-goals.ts`, `agent-system-slash-commands.ts`, `packages/host/src/application/agent-sessions/session-goal-rules.ts`, `agent-session-command-service.ts`, `agent-message-delivery-service.ts`, `packages/frontend-core/src/sessions/goals`, `agent-chat-goal-row.tsx`, and `apps/mobile/src/features/composer/goal-row.tsx`.

Each runtime owns its native goal. OpenDucktor stores no goal data and runs no goal loop. The live snapshot carries the `goal` that the adapter reports, and the frontend projects it into `AgentSessionState.goal`.

- `classifySystemSlashCommandInvocation` in core reads a `/goal` message as set, pause, resume, or clear, and refuses a bare command, a non-text part, an objective over 4000 characters, and any other command named `goal`.
- `resolveRuntimeGoalAvailability` and `goalCommandBlockedReason` in core check the `goals` capability and the read runtime version. The composer, `prepareUserMessage`, and the row command use the same checks. Each check reads the version of the runtime profile of the session, never the version of the default profile for a named one.
- `sendUserMessage` routes a `/goal` message to the adapter `controlGoal`. A `/goal` message follows the `/compact` queue rules: while a turn runs, the host refuses it as busy, and the queue keeps it. While an active goal drives the work, the runtime starts each next turn by itself. The queue then holds other messages until the goal stops, and a `/goal` message applies at once, like a row action. The delivery service reads the parts of an accepted goal command. A command that starts no work, such as pause or clear, releases the next queued message at once.
- `agent_session_goal_control` runs a row button action on the owned session. It does not hold the submission or change the queue.
- `useSessionGoalRow` gives each composer its goal row model. It reads only the goal and the scope of the session, so streamed text does not render it again. The row shows the status, the objective on one line, the runtime reason, and the runtime actions. It keeps no optimistic state.
- The slash menu of a session composer lists `/goal` when the session runtime has goals. Session composers that start no session do not list it.
- `useAgentChatSend` gives `typedGoalIsCommand`, which is true when the session runtime has goals. `useAgentChatComposerSubmit` then sends a typed `/goal` as a picked one, and `useComposerPolicy` applies the same rules to it. Without goals, a typed `/goal` is regular text.

## Host runtime lifecycle

Files: `packages/host/src/application/agent-sessions/agent-session-live-state-service.ts`, `agent-session-live-runtime-lifecycle.ts`, and `packages/host/src/ports/agent-session-live-adapter-port.ts`.

The live module owns runtime registration and ordered publication. Its internal lifecycle module owns registration leases, detach, and cleanup.

- Create one nominal registration lease for each adapter. Its bound mutation method retains the lease when copied. Prepared or detached leases cannot publish live changes.
- Detach and publish known removals under the live coordinator. Release native resources outside that coordinator.
- After a failed detach read, publish an authoritative snapshot of the remaining registrations. Keep the original read error and report any cleanup or publication errors.
- A host execution episode identifies a run. Renderer terminal state applies only to that episode. Current pending input takes priority.

## Usage-limit auto-resume

Files: `packages/host/src/application/agent-sessions/usage-limit-stops.ts`, `usage-limit-auto-resume-service.ts`, `packages/host/src/adapters/claude/claude-usage-limit-stop.ts`, `packages/frontend-core/src/sessions/session-view/interrupted-turn-notice.ts`, `use-usage-limit-auto-resume-cancel.ts`, `agent-chat-interrupted-turn-resume.tsx`, and `apps/mobile/src/features/session/header/session-resume-notice.tsx`.

The host owns every auto-resume decision. All its state stays in host memory, so a host restart loses cancels and attempts.

- `usage-limit-stops.ts` holds every rule and the state of each stop. It does no I/O, so its tests need no clock or fiber. It reports each session whose entry can change.
- `usage-limit-auto-resume-service.ts` runs the root and live reads, the schedule, the resume, the history rebuild, and the publication. It asks the rules what to do after each read.
- The service reads the live stream through the in-process observer of the live service. It never publishes inside the coordinator lane that delivers an envelope.
- A `turn_error` with `usageLimit` and a `messageId` names the stop. A later `turn_error` with the same ID updates its reset time. The stop is complete when its turn ends `failed` or `interrupted`.
- A user message, a Stop, a `continue` operation that the service did not start, or new foreground work ends the stop.
- An ended stop is never planned again in this host process, also when a runtime registers again and its history still ends with that stop.
- A reset update of a planned stop must still be later than the error. Otherwise the planned resume ends. A later reset moves a due stop back to scheduled with the new time. Before it resumes, the attempt checks the reset rule and the current due time again.
- A stop is eligible when the runtime descriptor sets `supportsUsageLimitAutoResume`, the reset is later than the error, the session is a root of an open workspace, and this process did not cancel or attempt the stop.
- The due time is the reset plus 30 seconds. One scheduler fiber waits for the earliest due time, at most 60 seconds at a time, so a computer that wakes resumes within a minute.
- At the due time, the service reads the roots again, the live snapshot, and the recovery read of the runtime. A missing root, blocking input, or an `unknown` recovery ends the stop. A `waiting` recovery moves the due time to the next reset and uses no attempt. Otherwise the service calls `AgentSessionCommandService.resumeSession` with `continue_interrupted_turn`, once.
- The service publishes `usage_limit_auto_resume_updated` through `publishUsageLimitAutoResume`. The live service retains the entries and puts them in each repository snapshot as `usageLimitAutoResumes`.
- When a runtime adapter registers, the service creates one reader with `createUsageLimitStopReader`, reads the latest stop of each root of that runtime in the background, and plans only resets in the future. The Claude reader lists the project folders once for all roots.
- `chat.autoResumeAfterUsageLimits` is a host preference. The config commit hook applies a save at once.
- `buildInterruptedTurnNotice` maps the usage limit, the entry, the local Resume state, and the time to the notice of both clients. `useUsageLimitAutoResumeCancel` runs Cancel auto-resume for both clients and keeps its state for one stop.
- A failed auto-resume shows its reason in the resume notice and, as for a failed manual Resume, as the session operation error in the transcript.

## Composer predictions

Files: `packages/host/src/application/agent-sessions/composer-predictions.ts`, `live-workflow-observations.ts`, `packages/frontend-core/src/sessions/composer/composer-prediction.ts`, `agent-chat-composer-policy.ts`, `packages/frontend/src/components/features/agents/agent-chat/agent-chat-composer-editor-keydown.ts`, and `apps/mobile/src/features/composer/composer-prediction.ts`.

The runner owns every prediction rule. The prediction stays in host memory, and the next turn clears it. [The runtime integration guide](runtime-integration-guide.md#composer-predictions) gives the runtime rules.

- `composer-predictions.ts` holds the setting, the turn rules, the text filters, the clears, and the request schedule for request runtimes. Adapters only push raw text in a `composer_prediction` change or answer `predictNextPrompt`.
- It reads the live stream inside the coordinator through the in-process observer of the live service. Its state changes are synchronous, and each change publishes a `session_upsert` in a later coordinator task.
- `live-workflow-observations.ts` keeps one prediction for each live session and adds `composerPrediction` to each snapshot. The upsert changes no activity, so it moves no `lastActivityAt` and sends no notification.
- `chat.composerPredictions` is a host preference. `runnerSettings.apply` pushes each save to the runner, and `lifecycle.start` reads it before the runtimes start. A failed read keeps predictions off.
- `useComposerPolicy` decides the offer in `ComposerPolicy.prediction` for both clients. `useSessionComposerPrediction` keeps the dismissed or answered turn of each session for one client connection, so the prediction stays hidden across navigation and remounts.
- Only main session composers pass the prediction: task, workspace, workflow designer, and side chat sessions. The queued-message editor and new chat drafts do not.

## Background tasks

Files: `packages/core/src/services/agent-session-background.ts`, `background-work-ledger.ts`, `packages/host/src/adapters/claude/claude-agent-sdk-background-task-list.ts`, `claude-live-session-background-tasks.ts`, `packages/adapters-opencode-sdk/src/opencode-background-session.ts`, `opencode-live-session-background.ts`, `packages/adapters-codex-app-server/src/codex-background-terminals.ts`, `packages/frontend-core/src/sessions/background-tasks`, `agent-chat-background-task-bar.tsx`, and `apps/mobile/src/features/composer/background-task-bar.tsx`.

Each runtime owns its background tasks. OpenDucktor stores no task data. The live snapshot carries `backgroundTasks` and `backgroundResultPending` from the adapter, and the frontend projects them into `AgentSessionState`. The rules are in [the runtime integration guide](runtime-integration-guide.md#background-tasks).

- `isAgentSessionWaitingOnBackground` in core is the one rule for the Background style. The session stays Running in every count, group, and rank. The host uses the rule for runtime impact. Frontend-core sets `waitingOnBackground` on summaries, workspace facts, sidebar entries, Kanban sessions, and workflow steps, and only style code reads it.
- `BackgroundWorkLedger` and `stopBackgroundWork` in core hold the rules that do not depend on a runtime: task ends, results, tracking loss, release, and Stop rounds. The OpenCode and Codex adapters extend the ledger and keep only native parsing and requests.
- `setSnapshotBackgroundWork` writes the reported work to a snapshot. The Claude and OpenCode host projections use it.
- `agent_session_background_task_stop` runs through `runScopedCommand` of the command service, then `stopBackgroundTask` of the control adapter port.
- `useSessionBackgroundTasks` gives each composer its task bar model. It reads the tasks only while the live state of the session is observed, so the bar hides and Stop sends nothing while the state is unknown. Each row carries one Stop view for desktop and mobile.

## Workspace metadata and notifications

Files: `packages/frontend-core/src/queries/workspace-sessions.ts`, `packages/frontend-core/src/queries/workspace-session-updates.ts`, and `packages/frontend-core/src/queries/agent-session-association.ts`.

One metadata subscription updates each shared query cache. Keep events that arrive during a record read until its cache commit. Discard a cancelled read's buffer once. Do not cancel a cold baseline or publish an incomplete baseline to apply an event.

Workspace navigation requires an exact stored runtime kind, external session ID, and working directory.

The host detects shared notifications for all open workspaces. Shells deliver the selected occurrences.

The server observer of each workspace projects the live changes that the runner publishes. It reads each change when its host event arrives, before the result of a later live attach. The observer attaches the workspace after its task and owner baselines, and drains the changes of the startup without owners, so requests that resolve during startup do not alert. A baseline `session_upsert` carries `provenance: "baseline"`, so the observer seeds it without an alert. The observer adds the task title, the workspace name, the role copy, and the chat label, and then selects each occurrence.

The subagent coordinator reports `SubagentWork` to the observer at each run change. An OpenDucktor subagent sends no idle, error, or launch failure notification. While the result of a subagent can still start a parent turn, the observer holds the idle notification of the parent. The next turn replaces it. The observer sends it when a subagent waits for the user or when its result cannot be delivered. A user stop drops it.

## Runtime readiness

Files: `packages/frontend-core/src/queries/host-runtime-status.ts`, `packages/frontend-core/src/runtime/host-runtime-status-owner.ts`, `packages/frontend-core/src/app-state/providers/host-runtime-status-provider.ts`, `packages/frontend-core/src/lib/runtime-readiness.ts`, `packages/frontend-core/src/lib/use-runtime-readiness.ts`, `packages/host/src/application/runtimes/host-runtime-service.ts`, and `packages/runtime-orchestration/src`.

Owns the host runtime status of each kind and the mapping to ready, checking, or blocked.

The host starts each enabled kind at host startup. One shared runtime of each kind serves every workspace. The frontend never starts, ensures, or polls a runtime.

Task-store checks keep their repository query keys and cached readiness across workspace switches. Opening the task composer is local UI, so a pending check does not disable New task. A confirmed task-store failure still blocks it.

The status owner subscribes to `openducktor://runtime-changed` before it reads the `runtime_status` baseline. It merges runtime and MCP bridge events into one Query snapshot by host instance and revision, so a late baseline cannot restore stale state. A reconnect reads one new baseline. A stream or read failure marks the status as not current.

`HostRuntimeStatusContext` is the only frontend runtime status context. Session actions and selected-session reads require the exact kind of that session to be `ready` and current. A runtime ID change or loss of ready state invalidates runtime-dependent Query data of that kind in every workspace.

Diagnostics start with an overview of all issues. The host group (agent runtimes, then Git and the OpenDucktor MCP bridge) comes before the selected workspace group (repository setup, then task store). Each runtime row shows its version, executable, state, last failure, and lifecycle action. `Restart` reads the restart impact, shows the affected live sessions in every workspace, and needs a confirmation.

## Selected history

Files: `history/session-history-loader.ts`, `history/use-selected-session-history-load.ts`, `support/session-history-chat-messages.ts`, `support/session-prompt.ts`, and `support/subagent-messages.ts`.

Owns one selected session history request, its load state, transient prompt context, message projection, merge with live messages, and subagent correlation.

The workspace rail's existing subscriptions also feed `packages/frontend-core/src/queries/agent-session-history-freshness-tracker.ts`. It records freshness versions for cached and retained history. Workspace switches flush buffered transcript events before retaining the old collection.

Rules:

- Mark, apply, fail, or reset one concrete session load.
- The caller that claims the load makes the request. Another caller reads the current session snapshot.
- Start the selected history load through the tagged async side-effect runner.
- Load history when state is `not_requested`, even if a live tail is visible.
- Merge history with current messages. Do not erase live items.
- A history read does not resume, discover pending input, change activity, set context, or drain events.
- `use-agent-orchestrator-operations.ts` decides if the loader reads pages. A remote host decides with `history.compact_pages.v1`. A local host decides by runtime with `LOCAL_HISTORY_IN_PAGES`. The session keeps `historyPagination`, and each transcript projection of a session must pass it on, because the transcript shows **Load earlier messages** from it.
- An earlier page goes in front of the messages and does not move the row that the user reads.
- `support/subagent-messages.ts` owns subagent formatting and correlation.
- A `call:` key names one tool call. Keep different call keys separate in live updates, history conversion, and history refresh, even when the calls share one child session.
- Transcript data lives in `SessionMessagesState`.

## Selected context

Files: `history/use-selected-session-context-load.ts` and `features/agent-chat-composer/context-usage/use-selected-session-context-usage.ts`.

Load context only when the selected live session has no context usage and the runtime is ready. Keep current context usage on the snapshot path. A failure uses the operation error path. It does not start history, polling, or all-session recovery.

## Durable records

Files: `support/persistence.ts`, `support/session-cache-effects.ts`, and `support/session-invariants.ts`.

Owns conversion between workflow sessions and durable task-store records, writes to the host and per-task query cache, and shared identity checks.

A durable write requires `workspaceRepoPath`. Missing repository identity is an invariant error. Do not skip the write. Durable records do not own transcripts, pending input, history projection, or system prompt display.

## Transcript events

Files: `events/session-transcript-events.ts`, `events/session-event-batching.ts`, `events/session-event-types.ts`, `events/session-lifecycle.ts`, `events/session-parts.ts`, `events/session-tool-parts.ts`, `support/session-turn-metadata.ts`, and `support/session-turn-timing.ts`.

Owns transcript event routing, per-session batching, todo event forwarding, active-turn anchors, and duration.

`support/image-generation-messages.ts` owns image message projection. `support/image-generation-settlement.ts` applies image lifecycle outcomes.

Rules:

- Live activity, pending input, context, and removal arrive as live-state messages. Only `agent-session-live-projection.ts` applies them to the Agent Studio session store. It also applies activity carried by a transcript event before transcript buffering. Transcript assembly cannot change activity.
- `projectObservedSessionActivity` in `session-read-model/agent-session-live-projection.ts` states the observed status rule. `projectSessionSnapshotActivity` in the same file states the snapshot policy: episode carryforward, pending-input override, terminal preservation, and message reset. `projectSessionTranscriptActivity` in `session-read-model/agent-session-live-activity.ts` states the transcript rule. The workspace activity projection in `packages/frontend-core/src/workspace-activity/`, which feeds the workspace rail and the session list, reuses these rules. Agent Studio also records local stop intent, which the rail does not receive, so their transcript results can differ when those inputs differ. Change each rule in its one function, not in a copy.
- `SessionTranscriptEventContext.session` is the only event target. Other capability groups do not copy session identity.
- Transcript text exists only in `session.messages`.
- `SessionTurnMetadata` owns turn anchors. `SessionTurnTiming` owns timing.
- A visible text snapshot replaces earlier text deltas for the same message. If the batcher delays a snapshot, it must also delay the deltas that extend it.
- Batching can reduce noisy stream updates. It cannot reconcile sessions, load history, poll, or decide runtime readiness.

## Assistant timing

Files: `hooks/use-orchestrator-session-state.ts`, `support/assistant-turn-duration.ts`, and `support/session-turn-timing.ts`.

`SessionTurnTiming` owns user-message anchors, assistant start times, previous completion times, and final duration. Do not expose its raw map or create a second timing store.

## Runtime references

File: `support/session-runtime-ref.ts`.

Use a route reference for host control and history. It contains `externalSessionId`, `repoPath`, `runtimeKind`, and `workingDirectory`.

Send and reply use the complete reference and a session scope assertion. The host derives native context, task role, and model settings. Do not add prompts, runtime IDs, or native request IDs to generic live observation.

## Prepare an existing session

Files: `packages/host/src/application/agent-sessions/session-turn-preparation.ts` and `agent-session-command-service.ts`.

Opening a chat prepares its selected session before enabling Send. Preparation creates or reattaches the session. Send uses current context and accepted settings without creating or reattaching a session.

The Prepare session quick actions select a role without starting a session. The user can choose the runtime and model in the composer. The first Send launches a fresh workflow session with those choices and the typed message through the host. This flow opens no session start dialog and sends no kickoff. Later sends use the selected session. If the host creates the session but cannot send the first message, the composer keeps the draft in that session for the user to send again.

## Pending input

Files: `session-read-model/agent-session-live-projection.ts`, `handlers/pending-input-actions.ts`, and `packages/host/src/application/agent-sessions/host-approval-policy.ts`.

The frontend owns pending-input projection, child attention, and opaque reply handles. The host owns read-only approval policy.

Keep native IDs in the host adapter. Keep pending payloads in live state. Do not persist them or add frontend overlay maps.

## Selected session view

Files: `pages/agents/agents-page-selection.ts`, `pages/agents/use-agent-studio-selection-controller.ts`, `pages/agents/selected-session/use-agent-studio-selected-session-view.ts`, `pages/agents/selected-session/selected-session-context.ts`, `components/features/agents/agent-chat/use-agent-chat-surface-model.ts`, and `transcript/session-transcript-state.ts`.

Owns the selected candidate, its identity, runtime readiness target, selected activity, selected model, and final transcript state.

Rules:

- Combine live summaries and durable records before selection. Resolve one candidate.
- `selected-session-view-projection.ts` walks the facts once. Do not repeat its branch logic in hooks.
- The view is passive. History and runtime-data owners make requests.
- A transcript stays in loading until it has a baseline or live rows. `loaded` and `unverified` show the baseline. A `stale` or `refreshing` transcript misses messages. When it is on screen, `useTranscriptStateOnScreen` keeps its messages, and the new read adds the missed ones in place. When it opens, it shows the loader until the new read ends. A failed refresh shows the baseline with its error state.
- `transcript/session-transcript-state.ts` owns runtime waiting, session loading, visible, and failed states.
- Use `selectedSessionIdentity !== null` for existence. Do not add `hasSession`.
- Keep `selectedSessionActivityState`, selected role, and `selectedSessionModel` as separate facts.
- Runtime kind and working directory belong to `selectedSessionIdentity`.
- `selected-session-context.ts` owns the task documents and the first document of the selected role session, not right-panel state.
- Read-only transcript history chooses a live session, runtime history, or an empty reason.
- `agent-chat/agent-chat-thread-state.ts` owns the renderable session, active key, notice, and reset window.

The selected view reads runtime, check, and read-model contexts. Do not pass those values through page shells. `AgentSessionReadModelStateContext` exposes one `sessionReadModelLoadState` and `reloadSessionReadModel`.

The repository read model key is repository plus task ID set. Task title, status, order, or document changes do not restart it. Durable records prove durable existence. The host snapshot proves live existence. Only a local `starting` session can exist for a short time without either source.

### Shared chat presentation

File: `components/features/agents/agent-chat/use-agent-chat-presentation.ts`.

Task and workspace wrappers use this hook for Claude skill mentions, child pending-input counts, runtime Recheck feedback, and the selected session accent. Child counts combine the activity snapshot with parent-visible requests and keep explicit child response identity. The task wrapper owns workflow notices, documents, and launch actions. Composer layout and transcript windowing stay with their existing owners.

### Rendered transcript cache

Files: `packages/frontend-core/src/sessions/transcript/use-agent-chat-transcript-model.ts`, `agent-chat-transcript-model-cache.ts`, `agent-chat-transcript-model-build.ts`, `agent-chat-transcript-cache-keeper.ts`, and `agent-chat-transcript-cache-provider.ts`.

The app shell owns `AgentChatTranscriptCacheProvider`. Task and workspace sessions share up to 24 rendered transcript models (`MAX_CACHED_TRANSCRIPTS`) across page and workspace switches, keyed by full session identity and thinking-message preference. Unregistered Query-owned runtime history keeps its own rendered model. The cache retains the skill references used to display Claude skill mentions. Row keys use native message identity, so older history rows do not change the keys of visible rows.

A change updates a model at once when at most 100 messages at the end changed. An append adds rows. A page of up to 1000 earlier messages also updates at once: its rows go before the rows that the model has, which keep their identity. Other changes cut the rows at the first changed message and build the rows from there. That message must keep its ID and its row, and the cut must not pass the system prompt row, which shows out of message order. Other changes need a full build in short slices.

- A chat applies a change that updates at once during its render, so a chat that opens or returns shows current rows on its first frame. A transcript of at most 100 messages without a model also builds during render.
- A full build runs after the render, in slices. A chat keeps its visible rows while it builds a large revision of the same session. A session without rows shows loading until its rows are ready.
- Desktop keeps at most six chats mounted (`MAX_MOUNTED_CHATS`). An older chat mounts again from its cached model.
- A mounted chat builds its own session. It registers the session with the keeper while it shows.
- The keeper updates the cached transcripts out of view. It waits `TRANSCRIPT_KEEP_DELAY_MS` (500 ms) after a store change so that live changes collect, then updates each changed transcript. A small change updates at once. Full builds run in slices, one at a time.
- The keeper drops the rows of a removed session or a replaced collection at once. It stops a build when a newer revision arrives, the cache drops its entry, or a chat shows the session.
- With `prepareActiveSessions`, the keeper also builds the transcripts of the active sessions of all open workspaces before the user opens them: up to 24, with the most recent activity first, after their history loaded. It builds each active session once. A transcript that the cache drops waits for the user until the session stops and starts again. Mobile sets it, because it does not keep closed chats mounted.
- Background updates preserve cache recency. Selection and preparation determine which entries stay cached.
- Cache updates do not read history or call the host. History reads stay with the history owners.

OpenCode live and history text-part rows keep the runtime's text, part IDs, and order. A final assistant event preserves separate parts and their whitespace when its text only trims a matching part. Changed final text still replaces a single part.

Final history text parts replace a live whole-message row with the same source ID. Keep each part's text separate when merging those rows. Keep live text when its history snapshot is still incomplete.

### Conversation minimap

Files: `components/features/agents/agent-chat/use-agent-chat-transcript-navigation.ts`, `use-agent-chat-window.ts`, `use-agent-chat-row-window.ts`, `agent-chat-thread.tsx`, `agent-chat-jump-highlight.css`, and `conversation-minimap/`.

`AgentChatThread` mounts the minimap beside the transcript scroll container, so Agent Studio, the Sessions Page, and subagent transcript tabs share it. The rendered transcript model lists one `userMessageAnchors` entry for each user message row. The list keeps its identity while only assistant output changes.

- `useAgentChatTranscriptNavigation` owns the jump, the jump highlight, and the viewport rows. `useAgentChatWindow` calls it after its own layout effects, so a landing reads the committed row window and scroll position. `jumpToRow` mounts a row window around a target that is not mounted, then puts the target near the top of the viewport before paint. In the latest row window, a target that cannot reach the top, or that lands within the bottom edge distance, goes to the bottom through `pin()`.
- A jump unpins like an upward user scroll. The scroll controller pin rules then apply without change.
- `readViewportRows` maps mounted `[data-row-key]` elements to row indexes with the window start. Mounted rows must render in row window order. A new window start notifies the viewport row listeners, because rows that mount above change the indexes of the rows on screen.
- The minimap shows from the first user message, when the setting is on and the transcript frame is wide enough.
- The minimap owns only UI state: hover, keyboard focus, the preview card, and the tick wave. Its rail stays outside the scroll container, so rail focus and keys never reach the scroll controller.
- The scroll controller owns wheel input from a control outside the transcript, such as the rail. It applies the same upward-wheel rule as a wheel over the transcript.
- Inside a dialog, the preview card goes into the dialog content, so it shows above the dialog layer.
- Settings > Sessions has the "Show conversation minimap" switch, saved as `showConversationMinimap`. Valid older `chat` settings default it to `true`, and the config remains version `4`. An older app with a strict `chat` schema can reject a config written by this version during a downgrade.

## Session navigation

Files: `packages/frontend-core/src/sessions/navigation/session-navigation-read-model.ts`, `components/layout/sidebar/session-navigation-list.tsx`, `components/layout/sidebar/session-navigation-rail.tsx`, and `pages/sessions/sessions-page.tsx`.

The sidebar owns task and workspace session navigation. It shows each durable root once in Needs you, Running, or Recent. The scope control changes the list between the current workspace and all open workspaces. It does not change the visible conversation. Collapsed icons keep the same groups and expose session details on hover and focus.

`components/layout/sidebar/session-entry-preview.tsx` owns one interactive preview per sidebar. The preview uses cached task and session records and the existing workspace activity observer. It does not load history, start a runtime, or attach another live observer. Task previews share metadata badges with the task detail sheet and role buttons with the Agent Studio header. A role button opens its latest session with the full session identity, or its task context when no session exists. Model and effort use compact pills. ArrowRight or Tab enters the preview. Escape, Close, or an outside click dismisses it. Reply controls keep it open during input.

`session-preview-pending-input.tsx` reuses the chat question and approval cards. A reply checks the current live request and uses its workspace, runtime kind, working directory, and external session ID. Child requests keep their child identity. The preview sends through the typed host live-reply commands without loading a transcript or changing the visible workspace. Successful replies wait for the live stream to clear the request. Failed replies show their error and keep the draft. A lost stream or failed status read disables replies.

The app shell also owns `contexts/DiffWorkerProvider.tsx`. The pool starts Pierre Highlights in its workers and on the main thread for the editor. Page and workspace switches retain the pool and its bounded highlight cache. Diff preloads handle their promises. A failed preload reports an error while its view is open. Closing that view stops error reporting for its pending work.

`pages/agents/agent-studio-navigation-state.ts` resolves the committed task selection. Task and workspace views render one conversation without browser tabs. `components/features/agents/session-view-controls.tsx` supplies the bottom panel and right panel toggles in the session header. The task header also shows the link of the pull request of the task. Workspace session actions expose rename and archive. Archive uses the existing worktree confirmation and unsaved-edit guard. Archive keeps a worktree that an open task or another saved chat needs.

`components/features/repository-actions/session-repo-actions.tsx` supplies the repository action button in both session headers. It reads actions from the repository config query, so a settings save updates it without a reload. It runs an action through the session panels controller, which opens a new terminal tab at the end of the bottom panel. The terminal scope gives the reason when the session has no usable working directory.

`pages/agents/agents-page-session-tabs.ts` owns workflow roles and session history choices. It does not own a task tab list.

`agent-studio-state-writer.ts` orders saved navigation actions for one workspace. The host applies each action to the latest config under serialized writes. `use-agent-studio-workspace-state-save.ts` saves the selected task and session through this path. The UI preserves legacy `openTaskIds` in the existing record shape but does not edit them. Background starts appear through their durable session records. They do not write tab state or depend on the retired background-tab setting. A missing requested task keeps its URL and shows an unavailable view without replacing the saved selection.

## Selected runtime data

Files: `hooks/use-session-runtime-data.ts`, `support/session-runtime-data-refs.ts`, `packages/frontend-core/src/types/selected-session-runtime-data.ts`, `packages/frontend-core/src/queries/agent-session-todos.ts`, `packages/frontend-core/src/queries/runtime-catalog.ts`, and `pages/agents/selected-session/use-agent-studio-selected-session-view.ts`.

Owns refs and Query reads for the selected model catalog and todos. It gates reads on runtime readiness and returns one view object with data, loading, and error.

Rules:

- Runtime data and todo events update their Query caches, not the session store.
- Query modules own keys, stale times, and disabled-query errors.
- The ref resolver owns read eligibility and stable runtime/session refs.
- The hook wires queries and builds the view.
- Lifecycle decisions use raw `AgentSessionState`, not a session object with runtime data attached.
- This owner does not resolve routes or own session identity, transcript, activity, or history state.

## Task documents

File: `pages/agents/use-agent-studio-documents.ts`.

Owns selected task document reads, refresh, optimistic workflow-tool updates, and processed event IDs.

Key event tracking by selected session identity. A short gap in loaded session state must not reset or replay processed events.

## Build tools state

Files: `pages/agents/shell/use-agents-page-build-tools.ts`, `pages/agents/right-panel/use-agents-page-right-panel-model.ts`, and `pages/agents/shell/use-agent-studio-git-conflict-header-model.ts`.

The page shell owns the build-tools snapshot and the git actions. The right panel model reads them and owns the Document, Diffs, Files, and CI Checks tool models. The Diffs view reads Git data only while the Diffs tab is selected in the shown right panel.

Rules:

- The session header reads the git conflict from the page shell. Do not send right panel state to the page shell from an effect.
- The workflow model builds the git conflict quick action. The header model hook adds it while the git actions report a conflict.
- Show the git conflict quick action only while the right panel is open. Git data does not refresh while the panel is closed.
- Keep git state through a right panel toggle or a Diffs tab close, so a running git action keeps its result. Both session kinds use `pages/agents/use-agent-studio-git-actions.ts`. Task workflow policy stays in the task adapter.
- Show action errors, a force push confirmation, or a local git conflict only in the repository and working directory where the action ran. Pull/rebase confirmations also belong to the original branch identity. Discard confirmations also belong to the original repository and directory, and they send the snapshot that the user reviewed.

`pages/workspace-sessions/workspace-session-content.tsx` owns `components/features/agents/use-workspace-session-tools.tsx` outside the panel layout. This hook keeps the shared Git action controller mounted when the tools view closes. Hidden tools disable comparison and diff reads and remove focus refresh listeners. An operation that finishes while hidden invalidates its original directory without reading it again. Reopening the tools reads current Git data.

The Git refresh coordinator does not report a lost host connection as a failed check. A manual Refresh shows the failure in its own state. Its Git reads are queries, so a read that lost the host pauses and keeps its data until the reconnect.

Deferred refreshes check the current view before each read. Branch and settings refreshes wait while tools are hidden. A repository, directory, or branch change discards work for the previous view.

Keep this hook in the session shell. Closing or hiding the Diffs tab only unmounts its view. Conflict assistance uses the same controller and keeps task workflow policy in the task adapter.

`frontend-core/src/git/conflicts` shares the conflict copy, the actions model, and the conflict requests. `features/git-conflict-resolution` keeps the desktop conflict controls. The task adapter retains the permitted Builder launch. The workspace adapter uses the existing action owner of saved workspace sessions through `use-workspace-conflict-chat-actions.ts`. A draft starts the same saved session, and a direct request leaves the composer draft intact. Selection guards cancel an unsent request after a context change, while an accepted startup stays in its original workspace cache.

Git status supplies the effective conflict directory but uses the comparison branch as its target. The frontend marks that target unavailable. The retained conflict controller keeps operation and branch facts from the original command and updates its file paths from Git status.

## Side chats

The host stores the logical parent and child in `side_chats`. Both ends use `handoffChatKey`. A side chat stays on its parent's runner. It has its own managed session, queue, permissions and draft. Reserve `parentExternalSessionId` for native subagents.

- `side-chat-commands.ts` checks the parent and selects a native fork or a bounded copy before it creates the child. A failed fork ends the start.
- A start ID lets the server reconcile a provisional child after a lost reply. `side-chat-acceptance.ts` checks first-message evidence in native history before it replaces a copied context boundary with a receipt. A mismatch preserves the queue and the replay cursor.
- `side-chat-context.ts` fixes the end of a copy when the child opens. The first send checks that range and replaces it with a receipt for the hidden context. A later handoff reads the inherited text from the verified child input.
- `side-chat-delivery.ts` records the first accepted message and uses the workspace naming model to name the side chat from the visible question. Without a model, the host uses the shortened question. The host can discard an unused child only when no delivery is pending.
- Users can rename a used, writable side chat or regenerate its name. `side-chat-naming.ts` reads the first visible child question from runtime history. Regeneration needs the workspace naming model. The host keeps the current name if generation fails or the user changes it during generation.
- `queries/side-chats.ts` loads the owners for one workspace. The session stream updates one owner at a time. Live session state supplies activity and pending requests.
- The [session tools](external-mcp.md#session-tools) and the session picker include used side chats. Direct links can also open an empty child. The client resolves the parent before it opens a child link.

## OpenDucktor subagents

- `sessions/composer/model-mentions.ts` searches enabled models for the current checkout. The composer, queue, and transcript reuse the model reference text codec.
- `queries/subagents.ts` reads the saved child links for a workspace. `sessions/subagent-live.ts` keeps live runs per connection and checkout outside the query cache.
- `sessions/transcript/managed-subagents.ts` merges launch receipts, live changes, and selected history by child and run ID. Keep one card per run and one list entry per session. A native subagent keeps its native correlation key.
- Show a result or question on its card. Omit the automatic input from the user messages only when the cards cover every run in the delivery. Keep ordinary messages, incomplete history and delivery failures visible.
- `sessions/side-chat-model.ts` resolves nested links. Only unanswered questions and approvals have a shortcut above the transcript. The shortcut opens the session that needs input. The root keeps Stop while delegated work is active.
- Keep the cause of a failed run on its card and the next step in its details. The root session shows the failure until delivery ends. A failed or uncertain delivery has its own warning and action.
- `sessions/session-view/use-subagent-action.ts` controls Stop and individual result resend. Ask the user to check both transcripts before a resend. Only the server decides when to deliver.

## Session panels

Files: `features/session-panels/panel-tab-kinds.ts`, `session-panel-layout.ts`, `session-panel-layout-store.ts`, `session-panel-bottom-rules.ts`, `use-session-panels.ts`, `use-session-panel-visibility.ts`, `session-panel.tsx`, `session-panel-split.tsx`, `session-panel-drop.ts`, and `session-panels-root.tsx`.

Owns the tabs of the right panel and the bottom panel of task and Workspace Session pages. The task page shell and the Workspace Session view each call `useSessionPanels` with the owner, the selection key, the terminal model, and the kinds that the page cannot show now. The pages give the content of each tool tab.

Rules:

- `PANEL_TAB_KIND_RULES` is the only place that names a tab kind. It holds the label, launcher description, icon, number of tabs, allowed panels, allowed owners, default state, and launcher presence of each kind. A later kind adds a rule and a content renderer. A page names only the kinds that it cannot show now, such as CI Checks without a linked pull request.
- A view kind, such as `tool_call`, shows something that the page opens for a moment. The page gives its view through `SessionPanelViewTabsContext`, and the layout never saves it. `useSessionPanels` takes `toolCallTab`: each new `revealRevision` adds the Tool call tab to the right panel when it has none, selects it, and opens the right panel. A close of the tab calls `onClose`. Without a call, the kind is not available and its tab leaves.
- Side chats, OpenDucktor subagents, and native subagent transcripts open only in the right panel of their parent. Select an existing tab for the same child. Keep side chat IDs in the layout until the host inventory confirms removal. Never save a native transcript tab or its selection.
- `useSessionChildTabs` gives the page only the root of the subagents, because each change of its result renders the full page. A view that shows subagent rows reads them itself, with `useSubagentTree` for all levels or `useDirectSubagentRows` for the first level of a session that the session store holds. For another session, use `useSubagentTree` with `directOnly`, which reads its history. Mount that view only while it shows. A subagent can report many times each second.
- `ChildTabStates` reads the OpenDucktor subagents of each parent chat once for all tabs of the panels that are not closed, and each tab selects its own state. A closed panel mounts no tabs, so it reads nothing. The closed bottom panel keeps its content mounted for its terminals, and an `Activity` stops the effects of its Subagents list. `SessionViewShownActivity` stops the list and the readers of a kept session view that is not on screen. Read the runs of one chat with `useChatSubagentRuns`, because the run store also holds the runs of all other chats of the workspace.
- Open a temporary side chat tab as soon as the user requests one. Show progress inside that tab. Replace it in place when the host returns the child ID. Never save the temporary tab. If the user closes it during startup, discard the child only if it remains unused and has no pending delivery.
- One layout belongs to each task, for all its role sessions, and one to each Workspace Session. Each role and each workspace session remembers its selected right panel tab. A role without a selection starts on its default tab. When the remembered tab closes or moves away, the panel selects its first tab, also after a restart.
- `reconcileSessionPanelLayout` applies the rules to a layout on each input change. It keeps the position of a kind that is not available, so CI Checks gets its position back. It drops a terminal tab only when the terminal list proves that its terminal ended.
- `canPlacePanelTab` is the one placement check for the launcher and moves. `canMovePanelTab` is the one move check for drag and drop and the move action. The launcher shows no card for a unique kind that is already open.
- Each client connection has one layout store. It keeps the layouts of all owners while the connection lives and saves tool tabs in the connection storage, one record for each owner. It does not save terminal tabs or the New tab. The layout record of a session draft is an exception: its optional `terminals` field saves the terminal ID, the panel, and the place of each terminal, so a reload shows the same tabs. A terminal that ended drops when the terminal list is current. The sessions page removes the records of tasks, workspace sessions, and workspaces that no longer exist. It removes the records of a workspace only when the open and the closed workspace lists are both current. It reads the IDs of all tasks from `task_ids_list`, because the Kanban task list hides old closed tasks.
- Each task and each Workspace Session saves the open state of both panels in its layout record, as the optional `open` field. All role sessions of a task share one state. Each open or close, by the user, an action, a separator collapse, or an automatic hide, saves the state of its owner.
- The layout store uses `connection.layoutStorage`. A remote host has its own key prefix in device storage, so its layouts stay after a reload.
- Without a saved state, the right panel of a task shows and the right panel of a Workspace Session stays closed. The bottom panel shows only while it holds a browser tab or a terminal that the user started. A saved closed panel stays closed. A return to a task or chat in the same run shows the panels as the user left them.
- A new session draft uses the `chat` owner with its draft ID, and the session takes that ID. So the panels, tabs, terminals, and pages stay mounted when the session starts, and nothing moves. The start of the session opens no panel.
- After a reload, a saved open bottom panel waits for the terminal list. It opens when it has a tab or discovery fails, and it saves closed when the synced list gives no tab.
- An open bottom panel closes when it loses its last tab. A tab that the host closes counts until it leaves, so a failed close keeps the panel.
- Only the shown session view applies the automatic rules and saves their result, so a kept role view never saves a state over a choice of the user. `session-panel-bottom-rules.ts` holds the full rules.
- Browser tabs that the first synced list finds, and saved tabs that the panels start, do not show the right panel. Only a new agent tab during the session shows it.
- The browser runtime keeps the browser tabs that this client closes, as `closingTabs`, and the tabs that it opens, by owner, as `openingTabs`, for all views. So every view hides a closing browser tab, as with terminals, and keeps an opening tab until the host lists it, closes it, or the open fails.
- Each panel has one presence: `opening`, `open`, `closing`, or `closed`. A panel is visible in all states except `closed`, so its content does not change while it closes. The Ctrl+` shortcut, an owner change, and the first render go to `open` or `closed` at once. A hidden session view has no size and runs no move, so its panels go to `open` or `closed` at once and it keeps no terminal focus request.
- `SessionPanelSplit` places the main area and one panel. When the panel opens or closes, the main area and the panel change size together with a transition that uses the sheet motion tokens. The separator moves with the panel edge. Its size changes only along the split axis, so its grip stays on the axis. The panel content keeps its open size at the inner edge, so it moves with that edge and does not lay out again. The panel clips the part of the content that is not in view. A toggle during a move reverses the transition from the current sizes. The group and the panel content clip their overflow and cannot scroll, so a focus or a tab that scrolls into view does not move the page. The split calls `onSettled` when no size transition runs on the panel any more. It calls `onSettled` at once when no transition starts. This occurs with reduced motion, with a panel that a drag made zero wide, and with a split that has no size because an ancestor is hidden. When the user makes an open panel zero in size with its separator, the split calls `onCollapsed`. The panel then hides at once. The separator stays mounted. It is disabled while the panel moves, and hidden while the panel is closed. An open or a close thus does not register the resizable group again. A group that registers in a hidden kept view ignores sizes until the view shows.
- `packages/frontend-core/src/workspace-sessions/session-work-folder.ts` gives the folder of Files, Diffs, the file search, and new terminals, for a session or its draft. A tab from another folder shows its folder. A draft with New worktree uses the checkout until its first message.
- The terminal model owns terminal processes, discovery, close, and viewports. The panels own terminal placement, order, and selection.

### Session draft tools

Files: `features/session-drafts/*`, `pages/workspace-sessions/workspace-session-content.tsx`, `pages/workspace-sessions/use-workspace-session-draft-actions.ts`, `packages/frontend-core/src/drafts/new-workspace-session-draft-store.ts`, and `packages/frontend-core/src/drafts/session-draft-tools.ts`.

- `WorkspaceSessionContent` is one shell for the draft stage and the chat. Keep both main areas at one place in the React tree, or the panels mount again when the session starts.
- `useSessionDraftToolItems` reports the terminals, web pages, file tabs, diff comments, and page annotations of the shown draft to the draft store. A draft with one of these items stays, also without text. Files and Diffs tabs do not count. Report a kind only while its list is current.
- `endSessionDraft` is the only discard action. It releases the tools on the host first, then discards the draft. The draft store removes the saved comments and the panel layout of each draft that ends without a session, through the `forget` option of its tools. When the release fails, the draft stays. When the session already exists, the draft only leaves the draft list.
- An expired draft closes its tools in the same way when the app loads the saved drafts.
- `session-draft-tools.ts` owns the host release and the comment removal. A client with session panels gives only `forgetSessionDraftPanels` to its connection.
- The sessions page reads the options of its draft with `useWorkspaceSessionDraftOptions`. Do not read the draft text there, or each typed character renders the page.
- The host saves a session before it sends the first message. The draft then leaves the list, but its saved text stays until the outcome of the message is known. `RetireStartedSessionDrafts` removes a saved draft whose session exists, such as after a reload during the start. It gives the text to the composer of the session at once. Then it reads `workspace_session_first_message_comments`, which waits for the launch to end. The command returns the `firstMessageComments` of the launch when the session got the message, and null when it did not. It clears the composer only when its whole content, with attachments, is still the saved draft. It clears a comment only when its ID and its text are in the returned list, so an edited or a later comment stays. Do not read the comments from the message text, and do not use dates for this.
- The draft page sets `typedGoalIsCommand`, because its first message can carry pending items. A typed `/goal` thus carries no comment and no annotation. The draft store keeps the typed text, so a session that does not get its first message shows the text that the user typed.
- The mobile app gives no `forgetSessionDraftPanels` to its connection, so its drafts work without tool items.

### File tabs

Files: `features/file-tabs/*`, `use-session-panel-file-tabs.ts`, the file rules of `session-panel-layout.ts`, and `components/features/agents/file-preview/file-editor-state.ts`.

A `file` tab shows one file of the session with the file viewer and editor of `task-execution-file-preview.tsx`. No file view covers the chat.

- The entry ID of a file tab comes from `taskExecutionSelectedFileKey`, so an owner has one tab for each file. The saved layout keeps the file, panel, order, and selection of each file tab, and no edit.
- `files.open` of `useSessionPanels` opens a file from the Files tab, a chat link, or View file of a Diffs tab. An open tab of the file takes the selection in its panel. Else the preview tab of the right panel shows the file, or a new preview tab opens at the end of the right panel. A chat link keeps focus in the chat. The other places move focus into the file view.
- A narrow window gives the page to the bottom panel, except while the bottom panel shows a file tab. The chat then stays beside the file.
- An owner has at most one preview tab, always in the right panel. Its label is italic. The first edit, a double-click on its label, Keep open, or a move to the bottom panel makes it a normal tab, so the next opened file never replaces unsaved edits. A restored preview tab is a normal tab.
- The New tab launcher has a file search above its cards. The page gives the folder of the Files tab, and the views, through `SessionFileTabsContext`. `searchFilePaths` ranks file name matches first, then matches on word starts and runs of letters, then shorter paths. A pick replaces the New tab with a normal file tab, or moves the open tab of the file there.
- The file tab registry keeps, for each client connection, one editor state for each open file tab (`createFileEditorStore`) and its scroll place. Every view of the tab edits that one state, so a move to the other panel keeps the draft, and a save that ends after its view left still ends. The leave policy and the draft come from that state. A closed tab leaves the registry, so a late save of its old editor changes nothing. Only the shown session view mounts file editors, and a view reads its file only while it shows.
- The preview tab keeps its view when it shows another file, so the old file stays until the next one is ready. It also keeps that view when it becomes a normal tab, so the first edit does not mount the editor again. The `viewKey` of a file tab entry holds this view key in memory only, and the saved layout does not store it.
- The registry tells its listeners only when the leave policy of a file or a discard count changes, not on each edit.
- A close of a file tab with unsaved edits asks first. `useFileTabsLeaveController` asks once for all unsaved file tabs of the shown task or chat before a session, workspace, or branch change, and an archive of the chat gets their drafts. A repository branch switch counts only files of the repository folder.
- A terminal that runs a command, as the live activity stream reports, opens the close confirmation at once and changes nothing behind it. Any other terminal tab hides at once while the host ends its terminal. If the host still asks for a confirmation, the tab comes back with the dialog.

## Composer

Files: `pages/agents/agent-studio-chat-surface-state.ts`, `pages/agents/chat-composer/use-agent-studio-chat-composer.ts`, `components/features/agents/model-picker/*`, `packages/frontend-core/src/sessions/model-selection/*`, `features/agent-chat-composer/context-usage/*`, `features/agent-chat-composer/prompt-input/*`, `packages/frontend-core/src/queries/use-runtime-model-catalogs.ts`, and `state/mutations/use-agent-model-favorites.ts`.

Owns model choices, favorites, search, draft scope, empty and kickoff state, context display, prompt-input runtime state, and runtime catalog queries.

Rules:

- A model choice is the exact `runtimeKind`, `providerId`, and `modelId` tuple.
- Choose either the selected session or the new-session draft.
- After a runtime handoff, a task chat or side chat keeps the draft of its first session on that runner. The composer and the offline view use the same draft key. A workspace chat keeps its workspace session ID.
- A failed or canceled send returns the submitted draft through its original persistence adapter. Read the latest text from that adapter, and never replace newer text or files. Restore an inactive draft without changing the active composer.
- The draft of a new workspace session keeps its message until the host saves the session, so a failed start does not add the message again. The next message that the user wrote stays in its own draft, and it shows again at the next Send.
- A summary can provide identity and selected model. Only loaded session state can provide status, messages, pending input, or context.
- Use one prompt-input runtime state for commands, skills, and file search.
- Pass `RuntimeWorkingDirectoryRef` for both session and repository targets.
- Repository tools use the repository root. A fresh workflow session uses the canonical task worktree.
- Pass selected identity and loaded session as separate facts. Do not make a composer session copy.
- Use the selected key for thread layout and autofocus. Do not derive it again from loaded state.
- Validate runtime, provider, and model against the target catalog before a model update.
- Apply live model restrictions only when a native session identity exists. `canChangeLiveProfile` in core supplies the same live profile rule to visible options and selection actions. A saved workspace draft still uses startup model options.
- The shared host command updates the native model, saves the durable choice, then publishes metadata. If the save fails, restore the previous native model before releasing the owner permit. A publication failure after a successful save must not roll back the native model.
- Core model-selection services own pure runtime, profile, variant, speed, and saved-choice rules. Client presentation and host enforcement use these rules.
- Task and workspace composers present accepted session settings. The selected chat creates or reattaches its session before enabling Send. Model, effort, speed, and profile changes use the explicit settings operation. Send never chooses or repairs them.
- The composer keeps the accepted session model, effort, speed, and profile even when a later catalog omits them. Catalog defaults apply to new sessions. An explicit settings change validates the new choice.
- The shared sender tracks Send activity and checks the captured recipient before attachment staging, after staging, and before transport. Task and workspace targets check the loaded session before transport.
- A prepared chat can send with its accepted settings while the model catalog loads or refreshes. The first send that launches a task session needs a model selection from its catalog. The composer uses available model capabilities to check attachments and requires the running turn's model to steer with attachments.
- The host validates ownership and delivers the content to a prepared session. It checks current blocking input before it prepares work and again before dispatch.
- A retained workspace pane owns its lifetime above React Activity. Each reveal prepares the selected session again before enabling its composer. Removing the pane or changing its recipient, workspace, or catalog target cancels a pending send.

### Desktop composer model and editor

Files: `components/features/agents/agent-chat/agent-chat.types.ts`, `use-session-composer-model.ts`, `composer-state.ts`, `agent-chat-composer.tsx`, and `composer-editor/*`. The mobile app keeps its own text field and shares only the draft, the composer policy, and the prompt input.

- `AgentChatComposerModel` has four groups: `promptInput`, `modelControls`, `activity`, and `delivery`. `promptInput` is the whole `SessionPromptInput` of `useSessionPromptInput` with the sources of pull requests and session mentions. Pass a group as it is, and do not copy its fields.
- `useComposerDraft` owns the draft of the composer and its latest value between renders. `useComposerSend` and `useComposerAttachments` change the draft only through it.
- `useAgentChatSurfaceModel` connects the composer to the transcript: it reads the messages for the prompt recall, and it scrolls to the end before a send.
- `useSessionComposerModel` builds the model of task and workspace sessions. `useNewDraftComposerModel` builds the model of a chat without a session. `composerStateOf` gives the flat state that the shared composer policy reads.
- `ComposerEditor` is the only way to the editor. `composer-editor.types.ts` and `composer-catalog.ts` hold its interface, and other modules import nothing else from its folder. Its draft goes in and out as `AgentChatComposerDraft`, and its handle has `focus`, `hasFocus`, and `insert`. Do not read its DOM from another module, and do not store its document. The `data-composer-editor` attribute is the one exception: it marks the focused or open editor for the card style and for Escape in the start dialog.
- The engine is Tiptap with the nodes document, paragraph, text, and `chip`. Each line of a text is a paragraph. A `chip` holds its draft segment and shows the chip component of the transcript.
- Make each change of the text a transaction, so undo can take it back. Use `dispatchUndoStep` for a change that undo takes back alone, such as a picked menu row or Command+Backspace.
- A new `draftKey` and a cleared draft start a new undo history, so undo never brings back the text of another chat or a sent message. A hidden session view keeps its history.
- `useComposerEditor` connects the parts of the editor. `useComposerEngine` creates and mounts the engine, `useShownDraft` keeps the document and the draft the same, and `useComposerClipboard` owns copy, paste, and drop.
- `useComposerMenu` owns the one open menu: its kind, rows, active row, and status.
- The Edit menu of the desktop app gives Undo and Redo to the contents that have the focus. In the app page, the focused editor gets them first, because Chromium does not know the history of the editor. See `apps/electron/src/main/edit-history-command.ts`.

Build-tool worktree reads belong to `frontend-core/src/git/task/use-task-git-panel.ts`, which `features/agent-studio-build-tools/use-agent-studio-build-tools-worktree-snapshot.ts` uses. Their key is repository, task ID, and task version. Git refresh belongs to `use-agent-studio-build-worktree-refresh.ts`. Transcript display state does not control either read.

## Session actions

Files: `handlers/session-actions.ts`, `handlers/send-agent-message.ts`, `handlers/stop-session.ts`, `handlers/session-model-actions.ts`, `handlers/pending-input-actions.ts`, and `handlers/public-operations.ts`.

Owns interactive send, stop, model update, pending-input replies, and presentation. `packages/frontend-core/src/sessions/start` owns launch requests.

The host owns complete workflow execution.

The shared send handler checks a typed accepted-message failure before ordinary send recovery. It upserts the native message once and adds a scoped failure notice. It completes the send action without restoring the accepted draft or resetting running state and pending input. Both task and workspace actions use this handler. Runtime-service conversion checks the exact session reference and preserves accepted model fields.

The sender returns `AgentMessageSendReceipt` for accepted, acknowledged, queued, or uncertain input. Its optional `assertCanSubmit` guard checks the captured recipient before transport. A task post-start workflow carries the receipt so conflict assistance does not treat startup as delivery or retry an accepted message.

Session removal clears preparation readiness. After a removal, the chat must prepare the same owned session before enabling Send again. Preparation readiness follows live presence: Codex keeps the session after Stop, so its preparation stays ready, while a runtime that removes the session on Stop prepares again. A failed preparation sends no message.

Rules:

- Action availability uses task, role, launch action, and loaded session. Transcript loading belongs to the selected view.
- An existing session gets runtime capability from its runtime data or `AgentSessionState.runtimeKind`, not the composer draft.
- A send, model update, or reply requires loaded session state. Missing state is an invariant error.
- Start requests capture workspace and task identity before host admission.
- The host saves ownership before the first instruction and preserves it after a send or publication failure.
- Runtime events cannot attach an unrelated root session.
- The runner presents the host result. If the runtime did not get or rejected the first instruction, the runner offers Retry. Retry sends the returned instruction through the shared send handler. Other send failures show the host error without Retry.
- Kanban and the task content of the Sessions page supply the Retry toast before notification delivery. The runner then marks the `failure.noticeId` as handled, so the host notification skips its in-app toast. A composer start restores the draft in the new session instead.
- Manual starts use the public launch command. Host Autopilot sends automatic requests with a start check to the same host launch service. The frontend only presents Autopilot outcomes through `state/providers/autopilot-provider.tsx`.
- Sessionless send uses the same start-availability rule as an explicit start.
- The start modal reads runtime definitions from runtime availability context.
- Action state owns busy, waiting, queued, and send-block rules. It does not copy identity or runtime-data loading.

## Read-only transcripts

Files: `components/features/agents/agent-chat/readonly-transcript/use-runtime-transcript-session-history.ts`, `use-runtime-transcript-interactions.ts`, and `use-session-transcript-surface-model.ts`.

Owns read-only history, preference for an existing live session, live pending input, and replies through a runtime context reference. It does not create global sessions, attach observers, resolve routes, or own workflow status.

When a history read fails, the live or cached messages stay visible and the transcript shows the failure notice with Retry.

## Task session records

Files: `packages/frontend-core/src/queries/agent-sessions.ts`, `session-read-model/task-session-records.ts`, `session-read-model/use-task-session-records.ts`, `hooks/use-repo-session-read-model.ts`, and `session-read-model/agent-session-workflow-records.ts`.

Owns per-task durable record queries and task session history for the Sessions page, the session list, Kanban, and task details.

Rules:

- Do not read session history from `TaskCard.agentSessions`.
- Repository startup keys record reads by task ID only.
- Reset invalidates the exact task record query. It does not call a session refresh command.
- `useAgentSessionListQueries` is the only fan-out for task session records. `useTaskSessionRecords` and the session list read through it. `useRepoSessionReadModel` attaches the live stream and commits the collection.
- Apply durable records before and after each live projection, then commit once. The first pass admits durable roots. The second pass restores durable workflow fields after live status is applied.
- Reject an unknown live root. Accept an unknown descendant only when its declared parent is already registered.
- Skip a record update when its read is unloaded, failed, or stale because it cannot prove deletion.
- Keep `liveReported` on session state. Do not add a presence store.

## Session navigation

Files: `pages/sessions/sessions-page.tsx`, `pages/sessions/session-views.tsx`, `pages/sessions/session-view-resolution.ts`, `pages/sessions/use-sessions-workspace-match.ts`, `features/session-navigation/sessions-route.ts`, `features/session-navigation/session-view-visibility.tsx`, `packages/frontend-core/src/sessions/navigation/session-navigation-target.ts`, `packages/frontend-core/src/sessions/navigation/session-view-context.ts`, `packages/frontend-core/src/sessions/navigation/visible-session-target.ts`, `packages/frontend-core/src/sessions/navigation/use-session-navigation-model.ts`, `packages/frontend-core/src/sessions/navigation/session-navigation-read-model.ts`, `components/layout/sidebar/session-selection-scope.tsx`, and `components/layout/sidebar/workspace-sidebar.tsx`.

The Sessions page shows one content at a time. The `kind` query value selects task content or workspace session content, and that content owns the other query values.

Rules:

- Build each session address with `buildSessionNavigationHref` in `features/session-navigation/sessions-route.ts`. The URL scheme is desktop route code, so it stays out of `packages/frontend-core`. A task session address names the workspace, task, native session ID, and role. A task context address names the workspace and task, and it can name a role. A workspace session address names the saved record ID.
- The workspace, task, and native session ID identify a stored task session. Read its runtime and working directory from the existing session read model. Keep those fields out of the URL.
- An address or saved selection opens a session only when exactly one session of the task has its external ID. More matches show an error.
- The address names its workspace. A new address for another workspace selects that workspace. A workspace change from elsewhere, such as the workspace rail, replaces the address with the address of the last kept view of that workspace and content kind. That address keeps only the page and selection keys. Thus a one-time request, such as a notification focus, does not repeat. This also applies while the address still waits for its own workspace. Without a kept view, the address names no selection. The content then restores its saved selection.
- A workspace switch that fails or that another workspace action interrupts shows the failure with Retry.
- A session entry of the session list opens its address at once, also for another workspace. The Sessions page then opens that workspace. During a workspace switch, an entry of the active workspace also selects that workspace again. This selection replaces the pending switch. A new address of the active workspace, also after Back, replaces a switch that the Sessions page started. A later return to the address of that switch starts it again.
- While the workspace of an address opens, the kept view of that address shows at once. It stays inert until the workspace is active. Its content stays inactive until then too. A status that only screen readers read tells that the workspace opens. The workspace switch renders in a transition, after the view paints. The view is on screen already. Thus its content turns active in that transition.
- `useSessionViews` keeps recent content mounted and hidden. Drafts, scroll positions, and terminals thus stay when the user goes back. `resolveSessionViews` selects the kept views and the view that shows the address. Each view keeps the search and history state of its address.
- `useSessionViews` stores the result of `resolveSessionViews` during render. For the same input, the resolver must return its own result unchanged. Otherwise React renders without end and stops with error 301.
- A switch is fast because it renders little before paint. The new view shows at once. The session list marks it in the same paint. After that paint, the contents of the old and new views take their new activity and address scope in one update. That update has default priority. It goes before transitions. It does not yield. A stream update cannot hold it back. Until then, the new view is inert. A new view has no paint to wait for. A preview that is on screen before it turns active has no paint to wait for either. The content of these views turns active at once. `SessionView` keeps the value of `SessionViewContext` stable. A scope change alone thus does not render the content again.
- Display decisions read `useSessionViewShown`. Behavior reads `useSessionViewActive`. `SessionViewShownActivity` shows a chat transcript with its view. Menus and dialogs sit in portals outside the view. `WhileSessionViewShown` thus removes headers and dialogs as soon as their view hides. `OnSessionViewHide` closes a dialog whose state stays in the view. The dialog then stays closed when the view shows again. The terminal close confirmation also closes when its view hides. Session panel content stays mounted with its kept view under `SessionViewShownActivity`. A switch thus paints the panel without a mount. Panel content that keeps a dialog in its own state closes it with `useOnSessionViewHide`, so the dialog does not open again on return. Only the active view adds page commands to the command palette.
- Publishers of the visible target read stable controls. A publish thus does not render the other views again.
- In the sidebar, only `SessionSelectionScope` and the session rows read the visible target. A new selection renders the rows and not the sidebar or its session model.
- Two kept views of one workspace and content kind never hold the same selection. Content that resolves the selection of another kept view leaves it to that view. Its address write then shows that view.
- The property test in `session-view-resolution.test.ts` checks the two rules above.
- A view takes each address that it shows. When its content shows more than the address names, the view holds what the content shows.
- The active view stays while the address names less than its selection. It also takes an address that adds to an empty selection or to a task without a session.
- A task address without a session goes back to the last view of its task. A workspace session address without a session goes back to the last workspace session view of the workspace.
- Content publishes the visible target after its own selection commits. The session list marks that target as selected. When a kept view shows, `SessionViews` publishes the target that the view last published. The list thus marks it in the paint that shows the view. That publish has no read key. Only active content marks its session as read. A pending, cancelled, or failed navigation never marks another entry.
- The session list reveals the selected entry before paint when it opens or the sidebar expands or collapses. Status, group, recency, and record updates keep the user's scroll position.
- Entry keys and the selected key both come from `sessionNavigationTargetKey`.
- A requested workspace session that is missing shows as unavailable. Only a restored selection without an explicit request can fall back to the first workspace session.
- Task and workspace content use `features/session-navigation/use-session-navigation-recovery.ts` and `session-navigation-error.tsx` for scoped navigation failures and explicit retries. Each scope keeps its storage and selection policy. A storage failure blocks content. A workspace selection-storage failure also blocks address normalization, including an explicit workspace session address.
- Task and workspace transcripts use `components/features/agents/agent-chat/use-failed-transcript-action.ts`. A loaded history failure retries history. A missing session with a failed observation reloads the read model. A workspace target mismatch also reloads the read model. Rejected retries remain visible in the selected content.
- A failed refresh of the workspace session list keeps the sessions and their content, and shows the error with Retry beside them. Only a failed first read replaces the sessions with an error.
- Content asks about unsaved edits before its own selection changes. A sidebar entry and a created workspace session ask before they navigate. A notification asks only when its target replaces the content with another workspace, another content kind, or another page.
- The session list reads tasks, task session records, workspace session records, and native activity times through their shared Query keys. `useAgentSessionListQueries` is the one fan-out for task session records.
- A task session list without data reports its repository's batch read until that read succeeds. A list with data keeps it while the batch read for other tasks loads or fails.
- Live facts come from the snapshot of the workspace activity observer that also feeds the workspace rail. Do not attach another live observer for navigation.
- The snapshot keeps one live state for each runner of a workspace. Read the state of a session through `runnerSessionLiveState` with the runner that owns it, so a runner that connects, fails, or goes offline changes only its own sessions. The rail tile shows what the ready runners report. It names a failed stream beside them, and shows an offline runner only when no runner is online.
- Only saved task roots, saved non-archived workspace roots, and blocked tasks without a saved session become entries. Subagent questions and permission requests count for their root. A side chat signals a waiting request or failure on the parent row. Its requests stay in the child.
- A workspace session has no entry while this client archives it. `getArchivingChats` of the background operation store names these sessions. The saved record stays in the query cache until the archive ends, so a failed archive shows the entry again.
- An entry has one group. Needs you comes before Running, and Running comes before Recent. Keep the Needs you and Running headers visible in both sidebar modes, also when their counts are zero. Recent appears when it has entries. Lost live status keeps known attention but shows no confirmed running or idle state.
- Running entries use saved session start time, newest first, with the target key to break ties. Task grouping uses this same order to select one running role session. Activity updates do not change this order or selection. Needs you and Recent entries use activity time.
- An entry in Needs you uses a warning surface and shows its attention reason. Selection strengthens the section color: amber for Needs you, blue for Running, and neutral for Recent. A thicker inset outline and a contrasting checkmark in the top-right corner identify the current session in both sidebar modes. The checkmark overlays the corner and does not reserve space in the row. Recent rows have neutral outlines and gaps between them. Rows have no left edge accent. An attention entry never uses the running style. Hover uses the theme's interactive surface tokens and keeps the section color.
- A session that changes its group moves to its new place in 320 ms, above the other rows. A new session fades in. A removed session or group fades out at its last place in 140 ms, behind the rows after it, which slide up at once and cover it. The motion uses only `transform` and `opacity`, so a busy page does not stop it. The copies that fade out are inert and hidden from assistive tools.
- A focused session that moves keeps the focus when its new row shows in the list. Otherwise the focus stays at its last place: on the next row of its group, the row before it, or the group header. A snooze or a wake sets the row aside, so the focus stays at its place also when a menu or a dialog closes. The sidebar never scrolls for a focus change.
- Reduced motion shows each change at once. Initial reads, scope changes, and sidebar mode changes show at once too. A session that comes back before its copy fades out shows again from that copy.
- Expanded session rows use the task's issue type icon or `MessagesSquare` for a workspace session. Task icons use the shared Kanban issue-type colors. Their subtitle shows the workflow role, when present, and the workspace name. Collapsed task session icons keep their workflow role.
- The workspace rail and session hover cards use `WorkspaceTile` with their own size variants.
- Expanded rows and collapsed icons use the same session details card on hover and focus. It shows the full title, workspace, session type or task role, attention or activity state, time, and faults. The card closes when its row or section starts to leave. Session rows and attention badges do not use native browser tooltips.
- A session fault stays on its entry also when the session has no live facts.
- A failed status read makes the entry status unavailable. For a session with a kept snapshot, the snapshot `statusUnavailableReason` tells. Without a snapshot, a fault with `statusUnavailable` tells. Context, todo, and title updates keep that status. Only a status update clears it.
- Known questions and permission requests keep such an entry in Needs you. Other session faults keep the live status.
- All workspaces scope names closed workspaces and incomplete removals with their recovery action. The collapsed list keeps them behind one warning button.
- Only a successful, current empty session read adds a blocked task without a saved session.
- New task keeps the workspace that was active when it opened. It names that workspace and blocks creation while another workspace is active.
- The expanded sidebar keeps New task as a split button. The collapsed sidebar has one plus button that opens the action menu, with New task first. Both menus show action labels without descriptions or a heading. Closing a creation dialog restores keyboard focus to its action.
- Activity time comes from the record's `lastActivityAt`. Older task sessions use `startedAt`; older workspace sessions use `createdAt`. The list labels those dates as start times. Metadata edits do not change the date.
- The host saves activity at message and turn boundaries, using the event timestamp. New input requests use the host clock because their snapshots have no event timestamp. Restore baselines, streaming output, repeated status reports, and idle cleanup do not move the date.
- Navigation lists do not load history, start sessions, resume sessions, or change runtime state. The committed chat view owns session preparation before its composer becomes ready.

## Startup sequence

1. Mount one session controller for each open workspace and read its tasks through the shared Query key.
2. Read each workspace's task and workspace session records through their shared Query keys.
3. At the same time, use the workspace activity observer's host-event subscription for each online checkout. Request a live snapshot from each runner for the controller. This step does not wait for step 2. Host observation already follows admitted workspaces and does not depend on this client attachment.
4. Runtime adapters read exact saved roots and verified descendants. Apply the durable records that are loaded before and after the live projection, then commit once. The store commit of a record that loads later applies the kept snapshot of the root that it adds.
5. Derive rows, activity, pending input, current context usage, and counters from that commit.
6. Apply ordered changes on the same channel. After a browser reconnect, apply the replayed changes. Attach again only after a replay gap or a host change.
7. Load history or missing context only for the selected session.

The read model for a runner is ready after the controller applies the current task records and the first live snapshot from that runner. Each live field shows when its source has it, before the read model is ready. Workspace record failures remain visible through `workspaceSessionRecordsError`. They do not stop the shared observer or fail task-session startup. History does not block startup.

## Regression tests

| Rule | Main tests |
|---|---|
| Open workspace switches, inactive warming, launches, and release | `state/agent-studio-workspace-transcripts.test.tsx`, `packages/frontend-core/src/app-state/providers/agent-studio-state-provider.test.tsx`, `packages/frontend-core/src/workspace-activity/workspace-session-live-source.test.ts` |
| Reload keeps active and waiting sessions | `session-read-model/agent-session-live-projection.test.ts`, host adapter tests |
| Snapshot comes before changes | `hooks/use-repo-session-read-model.test.tsx`, `agent-session-live-state-service.test.ts` |
| Lost live evidence clears only live state | `session-read-model/agent-session-live-projection.test.ts` |
| Task metadata does not restart the model | `hooks/use-repo-session-read-model.test.tsx` |
| Pending input survives startup and child projection | Live projection and runtime adapter tests |
| History stays selected-session only | `history/use-selected-session-history-load.test.tsx`, `history/session-history-loader.test.ts` |
| Context loads apart from history | `history/use-selected-session-context-load.test.tsx`, `codex-app-server-adapter.thread-open.test.ts` |
| Browser reconnect uses one host channel | `local-host-channel.test.ts` |
| One host connection state drives quiet waiting and recovery | `connection/local-host-channel.test.ts`, `connection/client-query-client.test.ts`, `local-host-transport.test.ts`, `recovery/state-recovery.test.ts` |
| Selected transcript display state | `transcript/session-transcript-state.test.ts`, `agent-chat-thread-state.test.ts`, selected view tests |
| Host prepares current turn context | `session-turn-preparation.test.ts`, `session-operation-owner.test.ts` |
| Runtime status follows events by revision | `packages/frontend-core/src/runtime/host-runtime-status-owner.test.ts` |
| Replies use normalized refs | `handlers/session-actions-pending-input.test.ts` |
| Read-only history and replies | Read-only transcript hook tests |

## Related work

Task `openduckto-j9sgg` moves session projection and history reconciliation into a shared client layer. The workspace controllers keep using the existing projection and history modules, and the shared stream uses the host-client attachment helper. This change does not copy those algorithms or change a runtime adapter. Task `openduckto-v9ax6` owns transcript derivation cost. Cross-workspace warming uses the existing cache and build rules.

## Guardrails

- Keep repository projection limited to durable records and the ordered host snapshot. It does not prepare sessions or select history.
- Use one selected history path and one transient prompt-context boundary.
- Use stored `runtimeKind` and `workingDirectory`. Missing route data is an error, not a reason to use the default runtime.
- A missing live snapshot is not an idle event. Keep history mounted, but clear runtime-owned active state.
- Keep runtime IDs and routes in adapters and the registry.
- `packages/frontend-core/src/sessions/agent-runtime-services.ts` selects an adapter from required `runtimeKind`. It does not repair a missing runtime.
- Keep live routes, pending input, and transcript streams out of task records.
- Give each hook only the concrete state owner it needs. Do not pass a general mutable ref set.
- Public operations call `agentEngine` reads directly. Do not add pass-through hooks.
- Child sessions own pending requests. Parent rows only link to child IDs.
- Operations context does not own read-model state or task-session refresh.
- Build one selected candidate list. Do not split live and durable selection paths.
