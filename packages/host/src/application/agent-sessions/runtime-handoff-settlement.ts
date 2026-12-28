import { readFramedHandoffReceipt, type projectHandoffEnvelope } from "./runtime-handoff-history";
import type { RuntimeHandoffCommandDependencies } from "./runtime-handoff-command-types";
import type {
  AgentChatHandoffSendInput,
  AgentChatRef,
  AgentMessageTarget,
  AgentSessionLiveRef,
  AgentSessionScope,
  HandoffContextPrefix,
  HandoffLink,
  RuntimeProfileId,
  SubagentActivation,
  WorkflowFailure,
} from "@openducktor/contracts";
import {
  agentSessionRefsEqual,
  agentSessionScopesEqual,
  type WithRuntimeSessionScope,
} from "@openducktor/core";
import { Clock, Effect } from "effect";
import { type HostError, HostValidationError } from "../../effect/host-errors";
import {
  handoffChatKey,
  handoffFailure as failure,
  keepAcceptedFailure,
  type HandoffSendResult,
} from "./runtime-handoff-result";

export type PendingHandoff = {
  firstSideChat?: {
    row: import("../../ports/side-chat-store-port").SideChatRow;
    parts: AgentChatHandoffSendInput["parts"];
  };
  sideChatCopy?: import("../../ports/side-chat-store-port").SideChatCopy;
  result: HandoffSendResult;
  staged?: WithRuntimeSessionScope<AgentMessageTarget> & {
    runtimeProfileId?: RuntimeProfileId | undefined;
  };
  admissionId?: string;
  observedAdmission?: true;
  receipt?: HandoffContextPrefix | null;
  partialHistory?: boolean;
  acceptedAt?: number;
  acceptedFailure?: WorkflowFailure;
};

export const createHandoffReceiptReader =
  (
    byChat: ReadonlyMap<string, PendingHandoff>,
    deps: Pick<RuntimeHandoffCommandDependencies, "readPrefix" | "digestPrefix">,
  ): Parameters<typeof projectHandoffEnvelope>[1] =>
  (event) =>
    Effect.gen(function* () {
      const attempt = [...byChat.values()].find(
        ({ staged, admissionId }) =>
          staged &&
          agentSessionRefsEqual(staged, event.sessionRef) &&
          admissionId === event.messageId,
      );
      if (attempt?.receipt) return attempt.receipt;
      const own = yield* deps.readPrefix(event.sessionRef);
      if (own?.firstMessageId === event.messageId) return own.receipt;
      const candidate = readFramedHandoffReceipt(event.message, deps.digestPrefix);
      const match = candidate ? yield* deps.readPrefix(event.sessionRef, candidate) : null;
      return match?.receipt ?? null;
    });

export type HandoffCommit = (input: {
  chat: AgentChatRef;
  link: HandoffLink;
  model: AgentChatHandoffSendInput["destination"];
  contextPrefix: HandoffContextPrefix | null;
  acceptedAt: number;
  subagent?: SubagentActivation;
  sideChatCopy?: import("../../ports/side-chat-store-port").SideChatCopy | undefined;
}) => Effect.Effect<void, HostError>;

export const releaseStagedHandoff = (
  attempt: PendingHandoff,
  release: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>,
) => {
  if (!attempt.staged) return Effect.void;
  const {
    runnerId,
    workspaceId,
    runtimeKind,
    runtimeProfileId,
    workingDirectory,
    externalSessionId,
  } = attempt.staged;
  const ref: AgentSessionLiveRef = {
    runnerId,
    workspaceId,
    runtimeKind,
    workingDirectory,
    externalSessionId,
  };
  if (runtimeProfileId) {
    ref.runtimeProfileId = runtimeProfileId;
  }
  return release(ref).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        delete attempt.staged;
      }),
    ),
  );
};

const matchesStagedDestination = (
  staged: WithRuntimeSessionScope<AgentMessageTarget> | undefined,
  ref: AgentSessionLiveRef,
  scope: AgentSessionScope | undefined,
): boolean =>
  staged !== undefined &&
  agentSessionRefsEqual(staged, ref) &&
  (scope === undefined || agentSessionScopesEqual(staged.sessionScope, scope));

export const hasStagedHandoffDestination = (
  attempts: Iterable<PendingHandoff>,
  ref: AgentMessageTarget,
): boolean => {
  for (const { staged } of attempts) {
    if (matchesStagedDestination(staged, ref, ref.sessionScope)) return true;
  }
  return false;
};

export function findAcceptedHandoffDestination(
  attempts: Iterable<PendingHandoff>,
  ref: AgentSessionLiveRef,
  scope: AgentSessionScope | undefined,
) {
  for (const { staged, result, receipt } of attempts) {
    const link = result.handoff.acceptedLink;
    if (link && matchesStagedDestination(staged, ref, scope))
      return { firstMessageId: link.firstMessageId, receipt };
  }
  return null;
}

export const settleAcceptedHandoff =
  (deps: {
    commit: HandoffCommit;
    nameSideChat?: import("./side-chat-commands").SideChatCommands["name"] | undefined;
    publishOwner: (chat: AgentChatRef) => Effect.Effect<void, HostError>;
    publish: (attempt: PendingHandoff) => Effect.Effect<void, HostError>;
    onCommit: (chat: AgentChatRef) => void;
    /** Releases the live session of the previous runtime, if it is still live. */
    releaseSource: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>;
  }) =>
  (attempt: PendingHandoff, firstMessageId: string) =>
    Effect.gen(function* () {
      const { staged, result } = attempt;
      if (!staged)
        return yield* new HostValidationError({
          field: "handoff",
          message: "The accepted destination session is unavailable.",
        });
      const linkTarget: HandoffLink["to"] = {
        runtimeKind: staged.runtimeKind,
        workingDirectory: staged.workingDirectory,
        externalSessionId: staged.externalSessionId,
      };
      if (staged.runtimeProfileId) {
        linkTarget.runtimeProfileId = staged.runtimeProfileId;
      }
      const link: HandoffLink = result.handoff.acceptedLink ?? {
        runnerId: staged.runnerId,
        from: result.handoff.expectedActive,
        to: linkTarget,
        firstMessageId,
        partialHistory: attempt.partialHistory ?? false,
      };
      attempt.acceptedAt ??= yield* Clock.currentTimeMillis;
      attempt.result = {
        ...result,
        pending: true,
        nativeOutcome: "accepted",
        handoff: { ...result.handoff, acceptedLink: link },
      };
      if (attempt.acceptedFailure) attempt.result.failure = attempt.acceptedFailure;
      else delete attempt.result.failure;
      yield* deps.publish(attempt);
      const commit = yield* Effect.result(
        deps.commit({
          chat: result.handoff.chat,
          model: result.handoff.destination,
          link,
          acceptedAt: attempt.acceptedAt,
          contextPrefix: attempt.receipt ?? null,
          ...(attempt.sideChatCopy && { sideChatCopy: attempt.sideChatCopy }),
          ...(staged.sessionScope.subagent && { subagent: staged.sessionScope.subagent }),
        }),
      );
      attempt.result.pending = false;
      if (commit._tag === "Failure") {
        attempt.result.failure = failure(
          "save",
          [attempt.acceptedFailure?.message, commit.failure.message].filter(Boolean).join(" "),
          "Check the handoff to save the accepted message without another send.",
        );
      } else {
        attempt.result.handoff.committed = true;
        deps.onCommit(result.handoff.chat);
        const publication = yield* Effect.result(
          Effect.gen(function* () {
            yield* deps.publishOwner(result.handoff.chat);
            if (attempt.firstSideChat && deps.nameSideChat) {
              yield* deps.nameSideChat(
                attempt.firstSideChat.row,
                staged,
                attempt.firstSideChat.parts,
              );
              delete attempt.firstSideChat;
            }
          }),
        );
        if (publication._tag === "Failure")
          attempt.result.failure = keepAcceptedFailure(
            attempt.acceptedFailure,
            failure(
              "publish",
              publication.failure.message,
              "Reopen the chat to see the committed handoff.",
            ),
          );
        // The saved link makes the source a previous runtime of the chat. No work can go to it
        // again, and its history reads do not need a live session. So release its agent process.
        const released = yield* Effect.result(deps.releaseSource(result.ref));
        if (released._tag === "Failure")
          attempt.result.failure = keepAcceptedFailure(
            attempt.result.failure,
            failure(
              "release",
              released.failure.message,
              "Restart OpenDucktor to stop the previous runtime session.",
            ),
          );
      }
      yield* deps.publish(attempt);
    });

/** The chats whose handoff still waits for its result in this host. */
export const unresolvedHandoffReads = (byChat: ReadonlyMap<string, PendingHandoff>) => ({
  hasUnresolvedHandoff: (chat: AgentChatRef): boolean => byChat.has(handoffChatKey(chat)),
  hasUnresolvedWorkspaceHandoff: (workspaceId: string) =>
    [...byChat.values()].some(({ result }) => result.handoff.chat.workspaceId === workspaceId),
  hasUnresolvedTaskHandoff: (ref: { workspaceId: string; taskId: string }) =>
    [...byChat.values()].some(({ result }) => {
      const { chat } = result.handoff;
      return (
        chat.kind === "task_session" &&
        chat.workspaceId === ref.workspaceId &&
        chat.taskId === ref.taskId
      );
    }),
});
