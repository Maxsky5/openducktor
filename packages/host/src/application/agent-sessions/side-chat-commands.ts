import { hasQueuedMessages } from "./queued-messages";
import { readRunnerFailure } from "../runners/runner-failure";
import { CurrentRunner, readRunnerId } from "../../ports/runner-registry-port";
import {
  RUNNER_DURABLE_JOURNAL,
  RUNNER_SIDE_CHAT_START_ID,
} from "@openducktor/contracts/runner-link";
import type { TryGuard } from "../../ports/operation-guard-port";
import {
  resolveRuntimeProfileId,
  type AgentChatRef,
  type AgentMessageSubmitResult,
  type AgentMessageTarget,
  type AgentSessionLiveRef,
  type SideChat,
  type SideChatDiscardUnused,
  type SideChatStart,
  type SideChatStartResult,
  type SideChatUpdateTitle,
  type WorkspaceRef,
  type RunnerWorkspaceRef,
  type AgentSessionAuthorizedRoot,
} from "@openducktor/contracts";
import {
  agentSessionRefKey,
  type WorkflowRolePolicy,
  type WorkflowRolePolicyScope,
} from "@openducktor/core";
import { Deferred, Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { AgentSessionTurnStorePort } from "../../ports/agent-session-turn-store-port";
import type { RuntimeAdmissionPort } from "../../ports/runtime-admission-port";
import type { SessionMcpService } from "../agent-assets/session-mcp-service";
import type { RuntimeOwnershipScopeDependencies } from "../workspaces/workspace-session-import-owners";
import type { AgentMessageDeliveryService } from "./agent-message-delivery-service";
import type { AgentSessionLiveControlPort } from "./agent-session-live-state-service";
import type { ReadInheritedHistory } from "./runtime-handoff-history";
import { handoffChatKey } from "./runtime-handoff-result";
import type { RuntimeHandoffCommandDependencies } from "./runtime-handoff-command-types";
import { hasBlockingInput, hasForegroundTurn } from "./session-foreground-readiness";
import { regenerateSideChatTitle } from "./side-chat-naming";
import { createSideChatLauncher } from "./side-chat-creation";
import { createSideChatDelivery, type SideChatDeliveryServices } from "./side-chat-delivery";
import {
  createSideChatContext,
  invalidSideChat,
  nativeMember,
  sideChatError,
} from "./side-chat-context";
import {
  AgentSessionMessageAcceptedError,
  AgentSessionAcceptanceUnknownError,
} from "../../ports/agent-session-send-error";
import { SessionOperationError } from "../../ports/session-operation-error";

export type SideChatServices = SideChatDeliveryServices &
  RuntimeOwnershipScopeDependencies & {
    turns: Pick<AgentSessionTurnStorePort, "listTurns">;
    admissionGate: RuntimeAdmissionPort;
    sessionMcp: Pick<SessionMcpService, "resolveStrict">;
    delivery: Pick<
      AgentMessageDeliveryService,
      "submit" | "listQueues" | "matchingSubmission" | "recordReceipt"
    >;
    sideChatFork: AgentSessionLiveControlPort["sideChatFork"];
    tryGuard: TryGuard;
    newId: () => string;
  };

export type SideChatCommandDependencies = SideChatServices &
  Pick<
    RuntimeHandoffCommandDependencies,
    | "runnerId"
    | "withRootLock"
    | "policyFor"
    | "resolveOwner"
    | "worktreeReads"
    | "runtime"
    | "readHistory"
    | "queries"
    | "digestPrefix"
    | "admission"
    | "readDestinationBudget"
  > & {
    creation: Pick<AgentSessionLiveControlPort, "startSession" | "forkSession">;
    readWorkflowRolePolicy: (
      scope: WorkflowRolePolicyScope,
    ) => Effect.Effect<WorkflowRolePolicy, HostError>;
    readInheritedHistory: ReadInheritedHistory<AgentMessageTarget>;
    hasPendingHandoff: (chat: AgentChatRef) => boolean;
  };

const childOwner = (chat: SideChat): AgentChatRef => {
  const { workspaceId } = chat.parent;
  if (chat.kind === "workspace_session")
    return { workspaceId, kind: "workspace_session", sessionId: chat.record.id };
  if (!chat.records[0]) throw new Error("Missing side chat task owner.");
  return { ...chat.parent, first: nativeMember(chat.records[0]) };
};

export function createSideChatCommands(deps: SideChatCommandDependencies) {
  const { store, runtime } = deps;
  const context = createSideChatContext(deps);
  const messageDelivery = createSideChatDelivery(deps, context);
  const launch = createSideChatLauncher(deps, context);
  const starting = new Map<string, { workspaceId: string; settled: Deferred.Deferred<void> }>();

  const queued = (target: AgentSessionLiveRef) =>
    hasQueuedMessages(deps.delivery.listQueues, target);

  const launchUnderParentLock = (input: SideChatStart, id: string) =>
    Effect.gen(function* () {
      const { parent } = input;
      const owner = yield* deps.resolveOwner(parent);
      const source = {
        ...owner.active,
        runnerId: yield* readRunnerId(deps.runnerId),
        workspaceId: parent.workspaceId,
        sessionScope: owner.scope,
      };
      const policy = deps.policyFor(owner.scope);
      const create = deps.worktreeReads.runWorktreeRead(
        source.workingDirectory,
        launch(input, id, source),
      );
      return yield* deps.admissionGate.admit(
        resolveRuntimeProfileId(source.runtimeKind, owner.active.runtimeProfileId),
        deps.withRootLock(source, policy.run(source, "start side chat", create)),
      );
    });

  const deliverQuestion = (
    { target, ref }: Effect.Success<ReturnType<typeof launch>>,
    saved: WorkspaceRef & { id: string },
    question: NonNullable<SideChatStart["question"]>,
  ) =>
    Effect.gen(function* () {
      const result = yield* Effect.result(
        deps.delivery.submit({ ...target, ...question, mode: "default" }),
      );
      if (result._tag === "Success") return result.success;
      const { failure } = result;
      const accepted =
        failure instanceof SessionOperationError
          ? failure.observation.acceptedInput
          : failure instanceof AgentSessionMessageAcceptedError
            ? failure.failure.acceptedMessage
            : undefined;
      const unknown =
        failure instanceof AgentSessionAcceptanceUnknownError ||
        readRunnerFailure(failure)?.kind === "outcome_unknown" ||
        (failure instanceof SessionOperationError &&
          failure.observation.nativeOutcome === "uncertain");
      if (!accepted && !unknown && !queued(ref)) {
        context.pending.delete(agentSessionRefKey(ref));
        yield* store.discard(saved);
        yield* runtime.releaseSession(ref);
        return yield* Effect.fail(failure);
      }
      yield* deps.report(ref, failure.message);
      const delivery: AgentMessageSubmitResult = accepted
        ? { kind: "accepted", acceptedMessage: accepted }
        : { kind: "acknowledged", submissionId: question.submissionId, outcome: "uncertain" };
      return delivery;
    });

  const start = (input: SideChatStart): Effect.Effect<SideChatStartResult, HostError> =>
    Effect.suspend(() => {
      const { parent, question } = input;
      const key = handoffChatKey(parent);
      if (starting.has(key))
        return Effect.fail(invalidSideChat("A side chat is already starting."));
      const settled = Deferred.makeUnsafe<void>();
      starting.set(key, { workspaceId: parent.workspaceId, settled });
      const id = input.sideChatId ?? deps.newId();
      const saved = { workspaceId: parent.workspaceId, id };
      let staged = false;
      return Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* CurrentRunner;
          if (
            connection?.authority.kind === "remote" &&
            (!input.sideChatId ||
              !connection.capabilities.includes(RUNNER_SIDE_CHAT_START_ID) ||
              !connection.capabilities.includes(RUNNER_DURABLE_JOURNAL))
          ) {
            return yield* invalidSideChat(
              "Update the client and the runner to start a remote side chat with a unique ID.",
            );
          }
          if (
            !(yield* deps.tryGuard(["sideChat", parent.workspaceId, id])) ||
            (yield* store.has(saved))
          )
            return yield* invalidSideChat(
              "This side chat ID is already in use. Reopen the original child.",
            );
          store.stage(id);
          staged = true;
          const child = yield* launchUnderParentLock(input, id);
          const delivery = question ? yield* deliverQuestion(child, saved, question) : null;
          store.unstage(id);
          staged = false;
          const current = question ? yield* store.get(saved) : child.sideChat;
          if (!current.used) yield* store.publish(saved);
          return { sideChat: current, delivery };
        }),
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (staged) store.unstage(id);
            starting.delete(key);
            Deferred.doneUnsafe(settled, Effect.void);
          }),
        ),
        Effect.mapError(sideChatError),
      );
    });

  const reconcileStarts = (
    scope: RunnerWorkspaceRef,
    roots: readonly AgentSessionAuthorizedRoot[],
  ) =>
    Effect.forEach(
      roots,
      (root) =>
        Effect.scoped(
          Effect.gen(function* () {
            const child = root.sideChat;
            if (!child) return;
            if (
              root.runnerId !== scope.runnerId ||
              root.workspaceId !== scope.workspaceId ||
              child.parent.workspaceId !== scope.workspaceId
            )
              return yield* invalidSideChat(
                "The provisional child belongs to a different checkout.",
              );
            const saved = { workspaceId: scope.workspaceId, id: child.id };
            const pending = () =>
              invalidSideChat(
                `The start of side chat ${child.id} is unresolved. Wait for the original runner to confirm its state and reconnect.`,
              );
            if (
              starting.has(handoffChatKey(child.parent)) ||
              !(yield* deps.tryGuard(["sideChat", scope.workspaceId, child.id]))
            )
              return yield* pending();
            const link = yield* store.findBySession(root);
            if (link) {
              if (
                link.id !== child.id ||
                handoffChatKey(link.parent) !== handoffChatKey(child.parent)
              )
                return yield* pending();
              return;
            }
            if (
              (yield* store.has(saved)) ||
              queued(root) ||
              context.pending.has(agentSessionRefKey(root))
            )
              return yield* pending();
            const state = yield* runtime.read(root);
            if (
              state.type !== "live" ||
              state.session.activity !== "idle" ||
              state.session.statusUnavailableReason ||
              hasForegroundTurn(state.session) ||
              hasBlockingInput(state.session)
            )
              return yield* pending();
            yield* runtime.releaseSession(root);
          }),
        ),
      { discard: true },
    ).pipe(Effect.mapError(sideChatError));

  const discard = (input: SideChatDiscardUnused) =>
    Effect.gen(function* () {
      const chat = yield* store.get(input);
      if (chat.used) return;
      const child = childOwner(chat);
      const owner = yield* deps.resolveOwner(child);
      const ref = {
        runnerId: yield* readRunnerId(deps.runnerId),
        workspaceId: input.workspaceId,
        ...owner.active,
      };
      const target = { ...ref, sessionScope: owner.scope };
      yield* deps.withRootLock(
        target,
        deps.policyFor(owner.scope).run(
          target,
          "discard side chat",
          Effect.gen(function* () {
            if ((yield* store.get(input)).used) return;
            const live = yield* runtime.read(ref);
            if (
              queued(ref) ||
              deps.hasPendingHandoff(child) ||
              (live.type === "live" &&
                (hasForegroundTurn(live.session) || hasBlockingInput(live.session)))
            )
              return yield* invalidSideChat(
                "Resolve the outstanding side chat delivery before discarding it.",
              );
            if (live.type === "live") yield* runtime.releaseSession(ref);
            yield* store.discard(input);
            context.pending.delete(agentSessionRefKey(ref));
          }),
        ),
      );
    }).pipe(Effect.mapError(sideChatError));

  const updateTitle = (input: SideChatUpdateTitle): Effect.Effect<void, HostError> =>
    Effect.gen(function* () {
      if (input.action === "rename") return yield* store.setTitle(input);
      const chat = yield* store.get(input);
      if (!chat.used || chat.readOnly)
        return yield* invalidSideChat(
          "Open an editable side chat with a sent message to change its name.",
        );
      yield* regenerateSideChatTitle(deps, chat, childOwner(chat));
    }).pipe(Effect.mapError(sideChatError));

  return {
    start,
    reconcileStarts,
    discard,
    updateTitle,
    list: (scope: WorkspaceRef) =>
      Effect.gen(function* () {
        // A reconnect must not mistake a staged child for a failed start.
        const pending = [...starting.values()].filter(
          (item) => item.workspaceId === scope.workspaceId,
        );
        yield* Effect.forEach(pending, (item) => Deferred.await(item.settled), { discard: true });
        return yield* store.list(scope);
      }).pipe(Effect.mapError(sideChatError)),
    ...messageDelivery,
    inheritance: (chat: AgentChatRef, members: readonly AgentMessageTarget[]) =>
      Effect.gen(function* () {
        const row = yield* store.find(chat);
        return row ? { row, ...(yield* context.inherit(row, members)) } : null;
      }).pipe(Effect.mapError(sideChatError)),
  };
}

export type SideChatCommands = ReturnType<typeof createSideChatCommands>;
