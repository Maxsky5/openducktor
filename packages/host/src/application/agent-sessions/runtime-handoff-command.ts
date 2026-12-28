import { readRunnerId } from "../../ports/runner-registry-port";
import {
  type AgentChatHandoffCheckInput,
  type AgentChatHandoffSendInput,
  type AgentChatRef,
  type AgentMessageTarget,
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveRef,
  type AgentSessionScope,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { literalSubagentParts, SUBAGENT_PROMPT } from "../subagents/subagent-prompt";
import { agentSessionRefsEqual, type WithRuntimeSessionScope } from "@openducktor/core";
import { Effect } from "effect";
import { createHostOperationWorkers } from "../../effect/host-operation-workers";
import { HostValidationError } from "../../effect/host-errors";
import type { AgentSessionOperationPolicy } from "./agent-session-operation-policy";
import type { createSessionCreationPreparation } from "./session-creation-preparation";
import { nativeMember } from "./side-chat-context";
import { sendOutcome } from "./agent-message-send-outcome";
import {
  prepareHandoffModel,
  readHandoffDestination,
  requireHandoffSourceReady,
  unsupportedHandoffParts,
} from "./runtime-handoff-readiness";
import {
  prepareRuntimeHandoffHistory,
  projectHandoffEnvelope,
  prepareRuntimeHandoffSource,
} from "./runtime-handoff-history";
import {
  handoffChatKey,
  handoffFailure as failure,
  keepAcceptedFailure,
  newHandoffResult,
  restoredHandoffResult,
  unknownHandoffSubmission,
} from "./runtime-handoff-result";
import {
  createHandoffReceiptReader,
  settleAcceptedHandoff,
  releaseStagedHandoff,
  findAcceptedHandoffDestination,
  hasStagedHandoffDestination,
  type PendingHandoff,
} from "./runtime-handoff-settlement";
import type {
  RuntimeHandoffCommandDependencies,
  RuntimeHandoffOwner,
} from "./runtime-handoff-command-types";

export type { RuntimeHandoffOwner };

const invalid = (message: string) => new HostValidationError({ field: "handoff", message });

export type RuntimeHandoffFactory = (
  creation: ReturnType<typeof createSessionCreationPreparation>,
  policyFor: (scope: AgentSessionScope) => AgentSessionOperationPolicy,
  withRootLock: ReturnType<
    typeof import("./session-operation-owner").createSessionOperationOwner
  >["withRootLock"],
) => ReturnType<typeof createRuntimeHandoffCommands>;

export const createRuntimeHandoffCommands = (deps: RuntimeHandoffCommandDependencies) => {
  const workers = createHostOperationWorkers();
  const attempts = new Map<string, PendingHandoff>();
  const byChat = new Map<string, PendingHandoff>();
  const operationKey = (input: AgentChatHandoffCheckInput) =>
    JSON.stringify([handoffChatKey(input.chat), input.submissionId]);

  const publish = (attempt: PendingHandoff) =>
    Effect.gen(function* () {
      const observation = { ...attempt.result, handoff: { ...attempt.result.handoff } };
      const published = yield* Effect.result(
        deps.runtime.publishOperation({ type: "session_operation_updated", observation }),
      );
      if (published._tag === "Success") return;
      const problem = keepAcceptedFailure(
        observation.failure,
        failure(
          "publish",
          published.failure.message,
          "Reconnect to read the current handoff result.",
        ),
      );
      const retained = yield* Effect.result(
        deps.runtime.retainOperation({ ...observation, failure: problem }),
      );
      // The server must still commit an accepted handoff when its runner disconnects.
      if (retained._tag === "Failure") attempt.result.failure ??= problem;
    });

  const settleAccepted = settleAcceptedHandoff({
    commit: deps.commit,
    nameSideChat: deps.sideChats?.name,
    publishOwner: deps.publishOwner,
    publish,
    onCommit: (chat) => {
      const staged = byChat.get(handoffChatKey(chat))?.staged;
      if (staged) deps.subagents?.rebind(chat, staged);
      byChat.delete(handoffChatKey(chat));
    },
    releaseSource: (ref) =>
      deps.runtime
        .read(ref)
        .pipe(
          Effect.flatMap((observed) =>
            observed.type === "live" ? deps.runtime.releaseSession(ref) : Effect.void,
          ),
        ),
  });

  const runSend = (
    input: AgentChatHandoffSendInput,
    attempt: PendingHandoff,
    owner: RuntimeHandoffOwner,
    source: AgentMessageTarget,
  ) =>
    Effect.gen(function* () {
      yield* requireHandoffSourceReady(source, deps);
      const { side, readSegments } = yield* prepareRuntimeHandoffSource(deps, input.chat, owner);
      const delegation = side?.row.delegation
        ? {
            subagentId: side.row.id,
            binding: side.row.delegation.binding,
            source: {
              runnerId: source.runnerId,
              workspaceId: source.workspaceId,
              ...nativeMember(source),
            },
          }
        : undefined;
      const { target, targetProfileId, model, models, promptInput } = yield* readHandoffDestination(
        deps.queries,
        input,
        owner,
        source,
        !!delegation,
      );
      const systemPrompt = delegation ? SUBAGENT_PROMPT : yield* owner.prepareSend;
      const content = delegation ? yield* literalSubagentParts(input.parts) : input.parts;
      const unsupported = unsupportedHandoffParts(content, promptInput, model);
      if (unsupported.length) {
        attempt.result.handoff.unsupportedPartIndexes = unsupported.map(({ index }) => index);
        return yield* invalid(unsupported.map(({ reason }) => reason).join(" "));
      }
      const parts = delegation ? content : yield* deps.resolveParts(content);
      const destination = {
        ...(yield* prepareHandoffModel(models, input.destination)),
        runtimeProfileId: targetProfileId,
      };
      const segments = yield* readSegments;
      attempt.result.handoff.destination = destination;
      yield* deps.requireDestinationAdmission(target.runtimeKind, targetProfileId);
      const started = yield* deps.creation.startSession(
        { ...target, systemPrompt, model: destination, ...(delegation && { delegation }) },
        side ? source.externalSessionId : undefined,
      );
      const staged: WithRuntimeSessionScope<AgentMessageTarget> & {
        runtimeProfileId: RuntimeProfileId;
      } = {
        runnerId: started.runnerId,
        workspaceId: source.workspaceId,
        workingDirectory: started.workingDirectory,
        runtimeKind: started.runtimeKind,
        runtimeProfileId: targetProfileId,
        externalSessionId: started.externalSessionId,
        sessionScope:
          delegation && started.delegation
            ? {
                ...owner.scope,
                subagent: { subagentId: delegation.subagentId, binding: started.delegation },
              }
            : owner.scope,
      };
      attempt.staged = staged;
      if (delegation && !started.delegation)
        return yield* invalid(
          "The destination did not confirm the inherited permissions. Update the runner before switching harnesses.",
        );
      attempt.result.handoff.destinationStartedAt = started.startedAt;
      const admissionId = deps.admission.create(staged.runtimeKind, operationKey(input));
      const budget = yield* deps.readDestinationBudget(staged, destination, model.contextWindow);
      const history = prepareRuntimeHandoffHistory({
        segments,
        inherited: side?.inherited,
        parts,
        antigravityAdmissionId: staged.runtimeKind === "antigravity" ? admissionId : undefined,
        ...budget,
        digest: deps.digestPrefix,
      });
      if (!history)
        return yield* invalid(
          "Earlier messages do not fit this model's available context. Choose a larger model or shorten the draft.",
        );
      if (side && !side.row.firstMessageId) {
        attempt.firstSideChat = { row: side.row, parts: input.parts };
        if (side.row.copy && history.receipt) {
          attempt.sideChatCopy = {
            partialHistory: history.partialHistory,
            context: {
              member: nativeMember(staged),
              prefix: history.receipt,
            },
          };
        }
      }
      attempt.receipt = history.receipt;
      attempt.partialHistory = history.partialHistory;
      yield* requireHandoffSourceReady(source, deps);
      if (delegation && deps.subagents)
        yield* deps.subagents.prepareHandoff(input.chat, source, staged);
      attempt.admissionId = admissionId;
      const outcome = yield* sendOutcome(
        deps.runtime.sendUserMessage({
          ...staged,
          systemPrompt,
          parts,
          submissionId: input.submissionId,
          delivery: "new_turn",
          ...(delegation && { resolvedQuestionRequestIds: [] }),
          handoff: { admissionId, historyPrefix: history.prefix },
        }),
      );
      const acceptedFailure =
        outcome.kind === "accepted_then_failed" && "acceptedMessage" in outcome.error.failure
          ? outcome.error.failure
          : null;
      if (outcome.kind === "accepted_then_failed" && acceptedFailure) {
        attempt.acceptedFailure = {
          ...failure(
            acceptedFailure.stage,
            outcome.error.message,
            "Review the destination transcript and reload its history if needed.",
          ),
          code: acceptedFailure.kind,
        };
      }
      const accepted =
        outcome.kind === "accepted" ? outcome.acceptedMessage : acceptedFailure?.acceptedMessage;
      if (accepted?.type === "user_message" && accepted.messageId === admissionId) {
        yield* settleAccepted(attempt, admissionId);
        return;
      }
      if (outcome.kind !== "busy" && outcome.kind !== "refused") {
        if (attempt.observedAdmission) {
          yield* settleAccepted(attempt, admissionId);
          return;
        }
        attempt.result.nativeOutcome = "uncertain";
        attempt.result.failure = failure(
          "send",
          outcome.kind === "unknown"
            ? outcome.error.message
            : "The runtime returned an unrecognized handoff receipt.",
          "Check delivery before sending again.",
        );
        return;
      }
      attempt.result.nativeOutcome = "refused";
      return yield* invalid(outcome.error.message);
    });

  const readReceipt = createHandoffReceiptReader(byChat, deps);
  return {
    sideChats: deps.sideChats,
    resolveOwner: deps.resolveOwner,
    readHistory: deps.readHistory,
    send: (input: AgentChatHandoffSendInput) =>
      workers
        .run(
          Effect.gen(function* () {
            const owner = yield* deps.resolveOwner(input.chat);
            yield* owner.requireWritable;
            const ref = {
              ...input.expectedActive,
              runnerId: yield* readRunnerId(deps.runnerId),
              workspaceId: input.chat.workspaceId,
            };
            const source = { ...ref, sessionScope: owner.scope };
            return yield* deps.withRootLock(
              source,
              deps.policyFor(owner.scope).run(
                source,
                "handoff",
                Effect.gen(function* () {
                  const key = operationKey(input);
                  const previous = attempts.get(key);
                  if (previous) return previous.result;
                  const current = yield* deps.resolveOwner(input.chat);
                  yield* current.requireWritable;
                  const expectedActive = nativeMember(current.active);
                  const active = {
                    ...expectedActive,
                    runnerId: ref.runnerId,
                    workspaceId: ref.workspaceId,
                    sessionScope: current.scope,
                  };
                  if (!agentSessionRefsEqual(source, active))
                    return yield* invalid(
                      "The active runtime changed. Reopen the chat and confirm the destination before sending.",
                    );
                  if (byChat.has(handoffChatKey(input.chat)))
                    return yield* invalid(
                      "Check the pending handoff before sending another message.",
                    );
                  const attempt: PendingHandoff = {
                    result: newHandoffResult(source.runnerId, { ...input, expectedActive }),
                  };
                  attempts.set(key, attempt);
                  byChat.set(handoffChatKey(input.chat), attempt);
                  yield* publish(attempt);
                  const sent = yield* Effect.result(
                    deps.worktreeReads.runWorktreeRead(
                      active.workingDirectory,
                      runSend(input, attempt, current, active),
                    ),
                  );
                  if (sent._tag === "Failure") {
                    if (attempt.staged?.sessionScope.subagent)
                      deps.subagents?.rebind(input.chat, active);
                    const released = yield* Effect.result(
                      releaseStagedHandoff(attempt, deps.runtime.releaseSession),
                    );
                    attempt.result.failure = failure(
                      "handoff",
                      released._tag === "Success"
                        ? sent.failure.message
                        : `${sent.failure.message} ${released.failure.message}`,
                      "Review the failure, then retry or choose the source runtime to keep editing.",
                    );
                    byChat.delete(handoffChatKey(input.chat));
                  }
                  attempt.result.pending = false;
                  yield* publish(attempt);
                  return attempt.result;
                }),
              ),
            );
          }),
        )
        .pipe(
          Effect.catch((cause) =>
            Effect.gen(function* () {
              const key = operationKey(input);
              const previous = attempts.get(key);
              if (previous) return previous.result;
              const result = newHandoffResult(yield* readRunnerId(deps.runnerId), input);
              result.pending = false;
              result.failure = failure(
                "admission",
                cause.message,
                "Resolve the reported issue before retrying the handoff.",
              );
              attempts.set(key, { result });
              return result;
            }),
          ),
        ),
    check: (input: AgentChatHandoffCheckInput) =>
      workers.run(
        Effect.gen(function* () {
          const attempt = attempts.get(operationKey(input));
          const owner = yield* deps.resolveOwner(input.chat);
          if (!attempt) {
            const restored = restoredHandoffResult(input, owner.links, (link) =>
              deps.admission.matches(link.to.runtimeKind, operationKey(input), link.firstMessageId),
            );
            if (!restored)
              return yield* unknownHandoffSubmission(
                {
                  ...owner.active,
                  runnerId: yield* readRunnerId(deps.runnerId),
                  workspaceId: input.chat.workspaceId,
                },
                input.submissionId,
              );
            const publication = yield* Effect.result(deps.publishOwner(input.chat));
            if (publication._tag === "Failure")
              restored.failure = failure(
                "publish",
                publication.failure.message,
                "Reopen the chat to see the committed handoff.",
              );
            return restored;
          }
          if (attempt.result.handoff.committed) return attempt.result;
          const source = { ...attempt.result.ref, sessionScope: owner.scope };
          return yield* deps.policyFor(owner.scope).run(
            source,
            "check handoff",
            Effect.gen(function* () {
              const accepted = attempt.result.handoff.acceptedLink;
              if (accepted && !attempt.result.handoff.committed) {
                yield* owner.requireWritable;
                yield* settleAccepted(attempt, accepted.firstMessageId);
              } else if (attempt.result.nativeOutcome === "uncertain" && attempt.staged) {
                yield* owner.requireWritable;
                const read = yield* Effect.result(deps.readStagedHistory(attempt.staged));
                const matched =
                  read._tag === "Success" &&
                  read.success.find(
                    (message) =>
                      message.role === "user" &&
                      message.state === "read" &&
                      message.messageId === attempt.admissionId,
                  );
                if (matched) yield* settleAccepted(attempt, matched.messageId);
                else {
                  attempt.result.failure = failure(
                    "check",
                    read._tag === "Failure"
                      ? read.failure.message
                      : "The destination has no conclusive receipt yet.",
                    "Keep the draft and check delivery again later.",
                  );
                  yield* publish(attempt);
                }
              }
              return attempt.result;
            }),
          );
        }),
      ),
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
    guardWork: (target: AgentMessageTarget) =>
      Effect.gen(function* () {
        for (const attempt of byChat.values()) {
          if (
            agentSessionRefsEqual(target, attempt.result.ref) ||
            (attempt.staged && agentSessionRefsEqual(target, attempt.staged))
          )
            return yield* invalid(
              "Check the pending handoff before starting more work in this chat.",
            );
        }
        yield* deps.checkActiveMember(target);
      }),
    stagedOwners: () =>
      [...byChat.values()].flatMap(({ staged, result }) =>
        staged ? [{ target: staged, chat: result.handoff.chat }] : [],
      ),
    isStagedHandoffMember: (ref: AgentMessageTarget) =>
      hasStagedHandoffDestination(byChat.values(), ref),
    acceptedDestination: (ref: AgentSessionLiveRef, scope: AgentSessionScope | undefined) =>
      findAcceptedHandoffDestination(byChat.values(), ref, scope),
    observe: (envelope: AgentSessionLiveEnvelope) => {
      if (
        envelope.type !== "transcript_event" ||
        envelope.event.type !== "user_message" ||
        envelope.event.state === "pending"
      )
        return;
      for (const attempt of byChat.values()) {
        if (
          !attempt.staged ||
          !agentSessionRefsEqual(attempt.staged, envelope.event.sessionRef) ||
          envelope.event.messageId !== attempt.admissionId
        )
          continue;
        attempt.observedAdmission = true;
        if (attempt.result.nativeOutcome === "uncertain") {
          const staged = attempt.staged;
          const accepted = envelope.event.messageId;
          const scope = staged.sessionScope;
          Effect.runFork(
            workers.run(
              deps.policyFor(scope).run(
                { ...attempt.result.ref, sessionScope: scope },
                "settle handoff",
                Effect.suspend(() =>
                  attempt.result.nativeOutcome === "uncertain"
                    ? settleAccepted(attempt, accepted)
                    : Effect.void,
                ),
              ),
            ),
          );
        }
      }
    },
    /** The saved receipt of a handoff user message, which the runner reads before it publishes. */
    readReceipt,
    projectEvent: (envelope: AgentSessionLiveEnvelope) =>
      projectHandoffEnvelope(envelope, readReceipt, deps.digestPrefix),
    shutdown: workers.shutdown,
  };
};
