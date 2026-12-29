import { sessionLiveRef } from "./agent-session-continuation-errors";
import { CurrentRunner } from "../../ports/runner-registry-port";
import { readRunnerFailure } from "../runners/runner-failure";
import { UncommittedReceiptError } from "./agent-message-send-outcome";
import { afterFactCommit } from "./session-fact-commit";
import { acceptanceFact, type AcceptanceFact } from "./agent-session-turn-recorder";
import { prepareSideChatAcceptance } from "./side-chat-acceptance";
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
  type AgentSessionHistoryMessage,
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
import { sideChatError, type createSideChatContext } from "./side-chat-context";
import {
  projectHandoffEnvelope,
  readFramedHandoffReceipt,
  stripDisplayPrefix,
} from "./runtime-handoff-history";

export type SideChatDeliveryServices = {
  store: SideChatStorePort;
  readVerificationHistory: (
    target: AgentMessageTarget,
    profileId?: string,
  ) => Effect.Effect<AgentSessionHistoryMessage[], HostError>;
  naming: WorkspaceSessionNamingDependencies;
  report: WorkspaceSessionRenameFailureReporter;
  runBackground: (effect: Effect.Effect<void, HostError>) => void;
};

export function createSideChatDelivery(
  deps: SideChatDeliveryServices &
    Pick<import("./side-chat-commands").SideChatServices, "delivery"> &
    Pick<
      import("./runtime-handoff-command-types").RuntimeHandoffCommandDependencies,
      "digestPrefix" | "admission" | "runtime" | "resolveOwner"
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
      const connection = yield* CurrentRunner;
      yield* afterFactCommit(
        Effect.sync(() =>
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
                yield* store.setTitle({
                  ...ref,
                  title: outcome.answer.title,
                  expectedTitle: title,
                });
            }).pipe(
              Effect.provideService(CurrentRunner, connection),
              Effect.catch((cause) =>
                report(
                  target,
                  `Could not save the side chat title. ${cause.message}`,
                  "workspaceSession.naming",
                ),
              ),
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
      const copy = pending?.transfer?.copy;
      const first = yield* store.accept({
        ...row.child,
        id: row.id,
        firstMessageId: accepted.messageId,
        copy,
      });
      yield* afterFactCommit(
        Effect.sync(() => {
          context.pending.delete(key);
        }),
      );
      if (first && !row.delegation) yield* name(row, target, parts);
    }).pipe(Effect.mapError(sideChatError));

  return {
    name,
    prepareAcceptance: (fact: AcceptanceFact) =>
      prepareSideChatAcceptance(deps, context, name, fact),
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
          ((!!event.submissionId && pending.request.submissionId === event.submissionId) ||
            pending.transfer?.admissionId === event.messageId)
            ? pending.request
            : deps.delivery.matchingSubmission(event.sessionRef, event);
        if (!submission) return envelope;
        const confirmed = { ...event, submissionId: submission.submissionId };
        const proof = yield* prepareSideChatAcceptance(
          deps,
          context,
          name,
          acceptanceFact(event.sessionRef, confirmed),
          confirmed,
        );
        yield* deps.delivery.recordReceipt(submission, confirmed, proof);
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
        if (!readFramedHandoffReceipt(event.message, deps.digestPrefix)) return output;
        const row = yield* store
          .findBySession(event.sessionRef)
          .pipe(Effect.mapError(sideChatError));
        const copy = row?.copy?.context;
        return copy && "member" in copy
          ? yield* projectHandoffEnvelope(
              output,
              () => Effect.succeed(copy.prefix),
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
        const first = !!row && !row.firstMessageId;
        const prepared = first ? yield* context.prepareFirst(row, request) : request;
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
          const confirmed = {
            ...accepted,
            submissionId: request.submissionId ?? accepted.submissionId,
          };
          if (!first && !deps.delivery.matchingSubmission(request, confirmed))
            return Effect.succeed(accepted);
          const side = first ? accept(request, confirmed, request.parts) : Effect.void;
          return deps.delivery.recordReceipt(request, confirmed, side).pipe(
            Effect.mapError(
              (cause) =>
                new UncommittedReceiptError(
                  {
                    sessionRef: sessionLiveRef(request),
                    acceptedMessage: accepted,
                    stage: "record_message",
                  },
                  cause,
                ),
            ),
            Effect.as(accepted),
          );
        };
        const result = yield* Effect.result(send(prepared, first));
        if (result._tag === "Failure") {
          const failure = result.failure;
          if (!(failure instanceof AgentSessionMessageAcceptedError)) {
            if (
              !(failure instanceof AgentSessionAcceptanceUnknownError) &&
              readRunnerFailure(failure)?.kind !== "outcome_unknown"
            )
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
