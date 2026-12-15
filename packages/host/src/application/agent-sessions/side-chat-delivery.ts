import {
  isAcceptedUserMessage,
  textAfterLeadingGoalCommand,
  type AgentSessionLiveEnvelope,
  type AcceptedAgentInput,
  type AcceptedAgentUserMessage,
  type AgentMessageTarget,
  type AgentSessionControlSendInput,
  type AgentSessionLiveRef,
  type AgentSessionUserMessagePart,
  type HandoffContextPrefix,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { Effect } from "effect";
import {
  shortenWorkspaceSessionTitle,
  visibleMessageText,
} from "../../domain/workspace-sessions/workspace-session-title";
import type { HostError } from "../../effect/host-errors";
import {
  AgentSessionAcceptanceUnknownError,
  AgentSessionMessageAcceptedError,
  messageAcceptedFailure,
} from "../../ports/agent-session-send-error";
import type { SideChatRow, SideChatStorePort } from "../../ports/side-chat-store-port";
import { namingFailureNotice } from "../naming/naming-service";
import {
  generateChatTitle,
  type WorkspaceSessionNamingDependencies,
} from "../workspaces/workspace-session-naming";
import type { WorkspaceSessionRenameFailureReporter } from "../workspaces/workspace-session-persistence-callbacks";
import { nativeMember, sideChatError, type createSideChatContext } from "./side-chat-context";
import {
  projectHandoffEnvelope,
  readFramedHandoffReceipt,
  stripDisplayPrefix,
} from "./runtime-handoff-history";

export type SideChatDeliveryServices = {
  store: SideChatStorePort;
  naming: WorkspaceSessionNamingDependencies;
  report: WorkspaceSessionRenameFailureReporter;
  runBackground: (effect: Effect.Effect<void, HostError>) => void;
};

export function createSideChatDelivery(
  deps: SideChatDeliveryServices &
    Pick<import("./side-chat-commands").SideChatServices, "delivery"> &
    Pick<
      import("./runtime-handoff-command-types").RuntimeHandoffCommandDependencies,
      "digestPrefix" | "admission" | "runtime"
    >,
  context: ReturnType<typeof createSideChatContext>,
) {
  const { store, report } = deps;
  const name = (
    row: SideChatRow,
    target: AgentSessionLiveRef,
    parts: readonly AgentSessionUserMessagePart[],
  ) =>
    Effect.gen(function* () {
      if (row.delegation) return;
      const visible = visibleMessageText(parts);
      const text = textAfterLeadingGoalCommand(visible) ?? visible;
      const title = shortenWorkspaceSessionTitle(text);
      if (!title) return;
      const ref = { workspaceId: row.workspaceId, id: row.id, action: "automatic" as const };
      yield* store.setTitle({ ...ref, title, expectedTitle: "Side chat" });
      deps.runBackground(
        Effect.gen(function* () {
          const outcome = yield* generateChatTitle(
            deps.naming,
            row.workspaceId,
            Effect.succeed(text),
          );
          if (outcome.status === "failed")
            return yield* report(
              target,
              namingFailureNotice(outcome.message, "the shortened message as the title"),
              "workspaceSession.naming",
            );
          if (outcome.status === "generated")
            yield* store.setTitle({ ...ref, title: outcome.answer.title, expectedTitle: title });
        }).pipe(
          Effect.catch((cause) =>
            report(
              target,
              `Could not save the side chat title. ${cause.message}`,
              "workspaceSession.naming",
            ),
          ),
        ),
      );
    }).pipe(Effect.mapError(sideChatError));

  const accept = (
    target: AgentMessageTarget,
    accepted: AcceptedAgentUserMessage,
    parts: AgentSessionUserMessagePart[],
  ) =>
    Effect.gen(function* () {
      const key = agentSessionRefKey(target);
      const row = yield* store.findBySession({
        ...target,
        workspaceId: target.sessionScope.workspaceId,
      });
      if (!row || row.firstMessageId) return;
      const pending = context.pending.get(key);
      let copy = pending?.transfer?.copy;
      let recovered: HandoffContextPrefix | undefined;
      if (row.copy && !copy && accepted.submissionId) {
        const receipt = readFramedHandoffReceipt(accepted.message, deps.digestPrefix);
        const key = JSON.stringify([row.id, accepted.submissionId]);
        if (receipt && deps.admission.matches(target.runtimeKind, key, accepted.messageId)) {
          recovered = receipt;
          copy = {
            partialHistory: row.copy.partialHistory,
            context: {
              member: nativeMember(target),
              prefix: receipt,
            },
          };
        }
      }
      const first = yield* store.accept({
        ...row.child,
        id: row.id,
        firstMessageId: accepted.messageId,
        copy,
      });
      context.pending.delete(key);
      if (first && !row.delegation) yield* name(row, target, parts);
      return recovered;
    }).pipe(Effect.mapError(sideChatError));

  return {
    name,
    confirmQueued: (
      envelope: AgentSessionLiveEnvelope,
    ): Effect.Effect<AgentSessionLiveEnvelope, HostError> =>
      Effect.gen(function* () {
        if (envelope.type !== "transcript_event" || !isAcceptedUserMessage(envelope.event))
          return envelope;
        const event = envelope.event;
        const pending = context.pending.get(agentSessionRefKey(event.sessionRef));
        const submission =
          pending &&
          (pending.request.submissionId === event.submissionId ||
            pending.transfer?.admissionId === event.messageId)
            ? pending.request
            : deps.delivery.matchingSubmission(event.sessionRef, event);
        if (!submission) return envelope;
        const confirmed = { ...event, submissionId: submission.submissionId };
        const recovered = yield* accept(submission, confirmed, submission.parts);
        // The runner retained only the IDs it knew when it published this event.
        if (!event.submissionId && submission.submissionId) {
          yield* deps.runtime
            .publishOperation({
              type: "submission_acknowledged",
              acknowledgement: {
                ref: event.sessionRef,
                kind: "message",
                messageId: event.messageId,
                submissionId: submission.submissionId,
              },
            })
            .pipe(Effect.catch((cause) => report(event.sessionRef, cause.message)));
        }
        const output = { ...envelope, event: confirmed };
        // A restarted server recovers this receipt after the runner has sent the raw message.
        return recovered
          ? yield* projectHandoffEnvelope(
              output,
              () => Effect.succeed(recovered),
              deps.digestPrefix,
            )
          : output;
      }),
    pendingPrefix: (ref: AgentSessionLiveRef, candidate?: HandoffContextPrefix) => {
      const current = context.pending.get(agentSessionRefKey(ref))?.transfer;
      return current && (!candidate || candidate.digest === current.receipt.digest)
        ? { firstMessageId: current.admissionId, receipt: current.receipt }
        : null;
    },
    send: (
      request: AgentSessionControlSendInput,
      send: (
        prepared: AgentSessionControlSendInput,
        firstSideChatMessage: boolean,
      ) => Effect.Effect<AcceptedAgentInput, HostError>,
    ) =>
      Effect.gen(function* () {
        const row = yield* store
          .findBySession({ ...request, workspaceId: request.sessionScope.workspaceId })
          .pipe(Effect.mapError(sideChatError));
        if (!row || row.firstMessageId) return yield* send(request, false);
        const prepared = yield* context.prepareFirst(row, request);
        const visible = (message: AcceptedAgentUserMessage) => {
          const prefix = prepared.handoff?.historyPrefix;
          return prefix && message.message.startsWith(prefix)
            ? {
                ...message,
                message: message.message.slice(prefix.length),
                parts: stripDisplayPrefix(message.parts, prefix.length),
              }
            : message;
        };
        const recordAccepted = (message: AcceptedAgentUserMessage) => {
          const accepted = visible(message);
          return accept(request, accepted, request.parts).pipe(
            Effect.mapError(messageAcceptedFailure(request, accepted, "record_message")),
            Effect.as(accepted),
          );
        };
        const result = yield* Effect.result(send(prepared, true));
        if (result._tag === "Failure") {
          const failure = result.failure;
          if (!(failure instanceof AgentSessionMessageAcceptedError)) {
            if (!(failure instanceof AgentSessionAcceptanceUnknownError))
              context.pending.delete(agentSessionRefKey(request));
            return yield* Effect.fail(failure);
          }
          const accepted = yield* recordAccepted(failure.failure.acceptedMessage);
          return yield* messageAcceptedFailure(request, accepted, failure.failure.stage)(failure);
        }
        if (result.success.type === "command_accepted") {
          context.pending.delete(agentSessionRefKey(request));
          return result.success;
        }
        return yield* recordAccepted(result.success);
      }),
  };
}
