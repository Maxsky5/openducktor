import {
  type AgentMessageQueueSnapshot,
  type AgentMessageSubmitInput,
  type AgentMessageSubmitResult,
  type AgentMessageTarget,
  type AgentSessionHistoryMessage,
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveSnapshot,
  formatMessageContextParts,
  holdsMessageContext,
  MESSAGE_CONTEXT_ENVELOPE_OPEN,
  formatSessionLink,
  resolveRuntimeProfileId,
  formatSessionId,
  type ListSessionsInput,
  type ListSessionsResult,
  parseSessionId,
  parseSessionLink,
  type PublicSessionEntry,
  type ReadSessionInput,
  type ReadSessionResult,
  type SessionAddress,
  type SendSessionMessageInput,
  type SendSessionMessageResult,
  type SessionDirectoryEntry,
  SESSION_WAIT_REPLY_MAX_CHARS,
  SESSION_WAIT_TIMEOUT_MS,
  TASK_CLOSED_STATE,
  type WaitSessionReplyInput,
  type WaitSessionReplyResult,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { Clock, Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import { readSessionPage } from "./session-read-page";
import { sessionMessageParts, type SessionMessagePartsDependencies } from "./session-message-parts";
import type { RuntimeSessionOwner } from "../../ports/workspace-session-store-port";
import {
  liveStatus,
  type SessionDirectory,
  type SessionDirectoryError,
} from "./session-directory-service";
import {
  type AgentUserMessagePart,
  classifySystemSlashCommandInvocation,
  goalCommandStartsWork,
} from "@openducktor/core";
import {
  createSessionSendTracker,
  type SendCommand,
  sessionSendTargetKey,
  type TrackedSend,
} from "./session-send-tracker";

/** A session that no client has open: its address and where its messages go. */
type SessionReattachTarget = {
  readonly address: SessionAddress;
  readonly target: AgentMessageTarget;
};

export type SessionToolsDependencies = SessionMessagePartsDependencies & {
  readonly directory: SessionDirectory;
  readonly readHistory: (
    target: AgentMessageTarget,
  ) => Effect.Effect<AgentSessionHistoryMessage[], SessionDirectoryError>;
  readonly findTaskStatus: (
    scope: WorkspaceRef & { taskId: string },
  ) => Effect.Effect<string | null, SessionDirectoryError>;
  /** Keep every step of the call on the same connection of the saved destination. */
  readonly onTarget: <A, E>(
    target: AgentMessageTarget,
    work: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | SessionDirectoryError>;
  readonly liveSnapshots: (
    target: AgentMessageTarget,
  ) => Effect.Effect<ReadonlyArray<AgentSessionLiveSnapshot>, SessionDirectoryError>;
  /** Prepares a session for messages, as opening its chat does. A ready session stays as it is. */
  readonly reattach: (session: SessionReattachTarget) => Effect.Effect<void, SessionDirectoryError>;
  readonly submit: (
    input: AgentMessageSubmitInput,
  ) => Effect.Effect<AgentMessageSubmitResult, SessionDirectoryError>;
  /** The message queues of a workspace on its runners. */
  readonly queues: (target: AgentMessageTarget) => readonly AgentMessageQueueSnapshot[];
  /** The live session events of the host. Wait follows the run of each send through them. */
  readonly liveEvents: (listener: (envelope: AgentSessionLiveEnvelope) => void) => () => void;
  readonly newSendId: () => string;
};

/** The calling session: the saved root session of a managed runtime, or none for other clients. */
export type SessionToolCaller = (RuntimeSessionOwner & { direct?: boolean }) | undefined;

/** A directory entry as an agent sees it: its link and its facts, without empty fields. */
const toPublicEntry = (entry: SessionDirectoryEntry): PublicSessionEntry => {
  const isTask = entry.kind === "task";
  const session: PublicSessionEntry = {
    link: entry.link,
    title: entry.displayName,
    type: isTask ? "task" : "chat",
    runtimeKind: entry.runtimeKind,
    status: entry.status,
    lastActivityAt: entry.lastActivityAt,
  };
  if (entry.sideChat) session.sideChat = { parentLink: formatSessionLink(entry.sideChat.parent) };
  if (entry.taskId) session.taskId = entry.taskId;
  if (entry.role) session.role = entry.role;
  if (entry.model) session.model = entry.model;
  if (isTask) session.workingDirectory = entry.workingDirectory;
  if (entry.archived) session.archived = true;
  return session;
};

const targetOf = (entry: SessionDirectoryEntry) => ({
  sessionId: entry.sessionId,
  link: entry.link,
  displayName: entry.displayName,
});

/** The command of a message that starts with one: a goal action that starts no work, or a turn. */
const sendCommandOf = (parts: AgentUserMessagePart[]): SendCommand => {
  const invocation = classifySystemSlashCommandInvocation(parts);
  return invocation.kind === "goal" && !goalCommandStartsWork(invocation.command)
    ? "no_turn"
    : "turn";
};

const ownerSessionId = (owner: RuntimeSessionOwner): string =>
  owner.kind === "task"
    ? formatSessionId({
        kind: "task",
        taskId: owner.taskId,
        externalSessionId: owner.externalSessionId,
      })
    : formatSessionId({ kind: "workspace", workspaceSessionId: owner.sessionId });

const sessionInputError = (value: string) =>
  new HostValidationError({
    field: "session",
    message: `'${value}' is not a session link or a session ID. Pass the link of a session from odt_list_sessions, which starts with openducktor://session?, or a session ID of this workspace, such as chat:<chatId>.`,
  });

/**
 * A session that the directory does not have. A session ID names a session of the workspace of the
 * call, so an ID of another workspace needs its link instead.
 */
const unavailableError = (value: string, workspaceId: string) =>
  new HostValidationError({
    field: "session",
    message: parseSessionLink(value)
      ? `Session ${value} is no longer available. Call odt_list_sessions to find the sessions of workspace ${workspaceId}.`
      : `Workspace ${workspaceId} has no session ${value}. For a session of another workspace, pass its link from odt_list_sessions.`,
  });

const statusOf = (
  send: TrackedSend,
  snapshot: AgentSessionLiveSnapshot | undefined,
  queue: AgentMessageQueueSnapshot | undefined,
): WaitSessionReplyResult => {
  const maxChars = SESSION_WAIT_REPLY_MAX_CHARS;
  switch (send.state) {
    case "removed":
      return { status: "removed", detail: "The message left the queue before the agent read it." };
    case "ended": {
      if (send.outcome === "failed")
        return {
          status: "failed",
          detail: send.error ? `The session failed: ${send.error}` : "The turn failed.",
        };
      if (send.outcome === "interrupted") return { status: "stopped", detail: "The turn stopped." };
      if (!send.reply) return { status: "completed" };
      const { text, messageId } = send.reply;
      // A cut reply names where its rest starts, as a cut message of a read does.
      if (text.length <= maxChars) return { status: "completed", reply: { text } };
      return {
        status: "completed",
        reply: { text: text.slice(0, maxChars), messageId, nextTextOffset: maxChars },
        detail: "The reply is cut. Read the rest with odt_read_session.",
      };
    }
    case "pending":
    case "inbox":
    case "accepted":
      if (send.state !== "accepted" && queue?.pause)
        return {
          status: "queue_paused",
          detail: `The queue of the session is paused: ${queue.pause.message}`,
        };
      if (liveStatus(snapshot) === "waiting_for_input")
        return {
          status: "waiting_for_input",
          detail: "The session waits for an answer from the user.",
        };
      return { status: "still_working" };
  }
};

/** The session tools that agents call: list, read, send, and wait. */
export type SessionTools = {
  readonly list: (
    workspaceId: string,
    input: Omit<ListSessionsInput, "workspaceId">,
  ) => Effect.Effect<ListSessionsResult, SessionDirectoryError>;
  readonly read: (
    workspaceId: string,
    input: Omit<ReadSessionInput, "workspaceId">,
  ) => Effect.Effect<ReadSessionResult, SessionDirectoryError>;
  readonly send: (
    workspaceId: string,
    caller: SessionToolCaller,
    input: Omit<SendSessionMessageInput, "workspaceId">,
  ) => Effect.Effect<SendSessionMessageResult, SessionDirectoryError>;
  readonly wait: (
    workspaceId: string,
    input: Omit<WaitSessionReplyInput, "workspaceId">,
  ) => Effect.Effect<WaitSessionReplyResult, SessionDirectoryError>;
};

/** A session ID to look up, and how the error names it when the session is not available. */
type SessionRequest = { sessionId: string; shown: string };

export const createSessionTools = (deps: SessionToolsDependencies): SessionTools => {
  const { directory } = deps;
  // The tracker is an internal seam: it follows the live events that the host gives.
  const tracker = createSessionSendTracker();
  deps.liveEvents(tracker.observe);

  /**
   * The session that a tool input names. A link names its own workspace, which can be another one.
   * A session ID names a session of the workspace of the call.
   */
  const sessionOfInput = (workspaceId: string, value: string) =>
    Effect.gen(function* () {
      const link = parseSessionLink(value);
      if (link) return { workspaceId: link.workspaceId, sessionId: formatSessionId(link) };
      const parsed = parseSessionId(value);
      if (!parsed) return yield* sessionInputError(value);
      return { workspaceId, sessionId: formatSessionId(parsed) };
    });

  /** One directory read of a workspace for the sessions that it names. */
  const lookupIn = (workspaceId: string, requests: readonly SessionRequest[]) =>
    Effect.gen(function* () {
      const { scope, entryOf } = yield* directory.lookup(
        workspaceId,
        requests.map(({ sessionId }) => sessionId),
        true,
      );
      const found = (request: SessionRequest) => {
        const entry = entryOf(request.sessionId);
        return entry
          ? Effect.succeed(entry)
          : Effect.fail(unavailableError(request.shown, workspaceId));
      };
      return { scope, found };
    });

  const resolve = (workspaceId: string, value: string) =>
    Effect.gen(function* () {
      const session = yield* sessionOfInput(workspaceId, value);
      const request = { sessionId: session.sessionId, shown: value };
      const { scope, found } = yield* lookupIn(session.workspaceId, [request]);
      return { scope, entry: yield* found(request) };
    });

  /**
   * The target of a send and the session of its caller, which works in the workspace of the call.
   * One directory read finds both when they share a workspace.
   */
  const resolveSend = (workspaceId: string, value: string, callerId: string | null) =>
    Effect.gen(function* () {
      const session = yield* sessionOfInput(workspaceId, value);
      const target = { sessionId: session.sessionId, shown: value };
      const caller = callerId === null ? null : { sessionId: callerId, shown: callerId };
      const sameWorkspace = session.workspaceId === workspaceId;
      const targets = yield* lookupIn(
        session.workspaceId,
        caller && sameWorkspace ? [target, caller] : [target],
      );
      let sender: SessionDirectoryEntry | null = null;
      if (caller) {
        const callers = sameWorkspace ? targets : yield* lookupIn(workspaceId, [caller]);
        sender = yield* callers.found(caller);
      }
      return { scope: targets.scope, target: yield* targets.found(target), sender };
    });

  const messageTarget = (scope: WorkspaceRef, entry: SessionDirectoryEntry): AgentMessageTarget => {
    return {
      runnerId: entry.runnerId,
      workspaceId: scope.workspaceId,
      runtimeKind: entry.runtimeKind,
      ...(entry.runtimeProfileId && { runtimeProfileId: entry.runtimeProfileId }),
      workingDirectory: entry.workingDirectory,
      externalSessionId: entry.externalSessionId,
      sessionScope:
        entry.address.kind === "task"
          ? {
              kind: "workflow",
              workspaceId: scope.workspaceId,
              taskId: entry.address.taskId,
              role: entry.address.role,
            }
          : { kind: "repository", workspaceId: scope.workspaceId },
    };
  };

  const liveSnapshotOf = (target: AgentMessageTarget) =>
    deps
      .liveSnapshots(target)
      .pipe(
        Effect.map((snapshots) =>
          snapshots.find(({ ref }) => sessionSendTargetKey(ref) === sessionSendTargetKey(target)),
        ),
      );

  const queueOf = (target: AgentMessageTarget) =>
    deps
      .queues(target)
      .find((queue) => sessionSendTargetKey(queue.target) === sessionSendTargetKey(target));

  const list: SessionTools["list"] = (workspaceId, input) =>
    // Agents get the newest activity first, with or without a filter. Only the picker ranks by match.
    directory.search({ ...input, workspaceId, includeSideChats: true, order: "recent" }).pipe(
      Effect.map(({ entries, nextCursor, total }) => ({
        sessions: entries.map(toPublicEntry),
        nextCursor,
        total,
      })),
    );

  const read: SessionTools["read"] = (workspaceId, input) =>
    Effect.gen(function* () {
      const { scope, entry } = yield* resolve(workspaceId, input.session);
      const ref = messageTarget(scope, entry);
      const history = yield* deps.onTarget(ref, deps.readHistory(ref));
      return yield* readSessionPage(toPublicEntry(entry), history, input);
    });

  const send: SessionTools["send"] = (workspaceId, caller, input) =>
    Effect.gen(function* () {
      // Only OpenDucktor writes the context envelope, so an agent cannot forge chips or user comments.
      if (holdsMessageContext(input.message))
        return yield* new HostValidationError({
          field: "message",
          message: `The message holds the OpenDucktor context marker ${MESSAGE_CONTEXT_ENVELOPE_OPEN}. Remove it and send plain text.`,
        });
      const { scope, target, sender } = yield* resolveSend(
        workspaceId,
        input.session,
        caller ? ownerSessionId(caller) : null,
      );
      // A link names one session of the host, so it tells the caller apart in every workspace.
      if (sender?.link === target.link)
        return yield* new HostValidationError({
          field: "session",
          message:
            "A session cannot send a message to itself. Pass the session ID of another session.",
        });
      const delegated = target.sideChat?.delegated === true;
      if (
        target.sideChat?.delegated &&
        (!caller?.direct ||
          !sender ||
          sender.link !== formatSessionLink(target.sideChat.parent) ||
          sender.externalSessionId !== caller.externalSessionId ||
          sender.runtimeKind !== caller.runtimeKind ||
          resolveRuntimeProfileId(sender.runtimeKind, sender.runtimeProfileId) !==
            caller.runtimeProfileId)
      )
        return yield* new HostValidationError({
          field: "session",
          message: "Only the direct parent can send a follow-up to this subagent.",
        });
      if (target.address.kind === "task") {
        const status = yield* deps.findTaskStatus({ ...scope, taskId: target.address.taskId });
        if (status === TASK_CLOSED_STATE)
          return yield* new HostValidationError({
            field: "session",
            message: `Task ${target.address.taskId} is closed, so its session ${target.sessionId} cannot receive messages. You can still read it with odt_read_session.`,
          });
      }
      const messageTargetRef = messageTarget(scope, target);
      return yield* deps.onTarget(
        messageTargetRef,
        Effect.gen(function* () {
          const snapshot = yield* liveSnapshotOf(messageTargetRef);
          // A saved session has a live snapshot before its runtime is ready for messages, such as after
          // a host restart, so every send reattaches it first, as opening the chat does. A session that
          // is ready reattaches at once.
          yield* deps.reattach({ address: target.address, target: messageTargetRef });
          const messageParts = delegated
            ? [{ kind: "text" as const, text: input.message }]
            : yield* sessionMessageParts(deps, messageTargetRef, input.message);
          // A command runs only at the start of a message, so a command message has no sender note.
          const startsWithCommand = messageParts[0]?.kind === "slash_command";
          if (startsWithCommand && input.mode === "steer")
            return yield* new HostValidationError({
              field: "mode",
              message:
                "A message that starts with a slash command cannot steer the running work. Send it with mode default.",
            });
          const parts =
            startsWithCommand || delegated
              ? messageParts
              : formatMessageContextParts({
                  sender: sender ? { kind: "session", ...targetOf(sender) } : { kind: "tools" },
                  body: messageParts.map((part) =>
                    part.kind === "text" ? part : { kind: "opaque" as const, value: part },
                  ),
                }).map((part) => (part.kind === "text" ? part : part.value));
          const sendId = deps.newSendId();
          tracker.track(
            sendId,
            sessionSendTargetKey(messageTargetRef),
            startsWithCommand ? sendCommandOf(parts) : null,
          );
          const result = yield* deps
            .submit({
              ...messageTargetRef,
              submissionId: sendId,
              mode: input.mode,
              parts,
            })
            .pipe(Effect.tapError(() => Effect.sync(() => tracker.forget(sendId))));
          let delivery: SendSessionMessageResult["delivery"];
          // A steer to an idle session starts a new turn, as a user steer does.
          const started =
            input.mode === "steer" && liveStatus(snapshot) === "running" ? "steered" : "started";
          if (result.kind === "accepted") {
            if (result.acceptedMessage.type === "user_message")
              tracker.accepted(
                sendId,
                result.acceptedMessage.messageId,
                result.acceptedMessage.state === "read",
              );
            else tracker.commandAccepted(sendId);
            delivery = started;
          } else if (result.kind === "queued") delivery = "queued";
          else delivery = result.outcome === "accepted" ? started : result.outcome;
          const sent: SendSessionMessageResult = { sendId, delivery };
          const pause = queueOf(messageTargetRef)?.pause;
          if (pause) sent.queuePaused = pause.message;
          else if (delegated && delivery !== "uncertain")
            sent.note =
              "The result arrives automatically. Skip odt_get_subagent and odt_wait_session_reply. End your turn or continue other work.";
          return sent;
        }),
      );
    });

  const wait: SessionTools["wait"] = (workspaceId, input) =>
    Effect.gen(function* () {
      const { scope, entry: target } = yield* resolve(workspaceId, input.session);
      const ref = messageTarget(scope, target);
      const key = sessionSendTargetKey(ref);
      const deadline = (yield* Clock.currentTimeMillis) + SESSION_WAIT_TIMEOUT_MS;
      for (;;) {
        const send = tracker.get(input.sendId);
        if (!send)
          return yield* new HostValidationError({
            field: "sendId",
            message: `This host does not know send ${input.sendId}. It forgets sends after a restart. Read the session with odt_read_session instead.`,
          });
        if (send.target !== key)
          return yield* new HostValidationError({
            field: "sendId",
            message: `Send ${input.sendId} went to another session. Pass the session that odt_send_session_message returned.`,
          });
        const status = statusOf(send, yield* deps.onTarget(ref, liveSnapshotOf(ref)), queueOf(ref));
        const remaining = deadline - (yield* Clock.currentTimeMillis);
        if (status.status !== "still_working" || remaining <= 0) return status;
        // The next change of the target or the time limit, whichever comes first.
        yield* Effect.raceFirst(
          Effect.sleep(remaining),
          Effect.callback<void>((resume) => {
            const cancel = tracker.onNextChange(key, () => resume(Effect.void));
            return Effect.sync(cancel);
          }),
        );
      }
    });

  return { list, read, send, wait };
};
