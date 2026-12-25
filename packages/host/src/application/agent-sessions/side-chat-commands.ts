import { hasQueuedMessages } from "./queued-messages";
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
} from "@openducktor/contracts";
import {
  agentSessionRefKey,
  type WorkflowRolePolicy,
  type WorkflowRolePolicyScope,
} from "@openducktor/core";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { AgentSessionTurnStorePort } from "../../ports/agent-session-turn-store-port";
import type { RuntimeAdmissionPort } from "../../ports/runtime-admission-port";
import type { SessionMcpService } from "../agent-assets/session-mcp-service";
import type { RuntimeOwnershipScopeDependencies } from "../workspaces/workspace-session-import-owners";
import type { AgentMessageDeliveryService } from "./agent-message-delivery-service";
import type { AgentSessionLiveControlPort } from "./agent-session-live-state-service";
import type { ReadInheritedHistory } from "./runtime-handoff-history";
import { waitForChatRuntimes } from "./runtime-handoff-readiness";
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
import { AgentSessionMessageAcceptedError } from "../../ports/agent-session-send-error";
import { SessionOperationError } from "../../ports/session-operation-error";

export type SideChatServices = SideChatDeliveryServices &
  RuntimeOwnershipScopeDependencies & {
    turns: Pick<AgentSessionTurnStorePort, "listTurns">;
    admissionGate: RuntimeAdmissionPort;
    sessionMcp: Pick<SessionMcpService, "resolveStrict">;
    delivery: Pick<AgentMessageDeliveryService, "submit" | "listQueues" | "matchingSubmission">;
    sideChatFork: AgentSessionLiveControlPort["sideChatFork"];
    newId: () => string;
  };

export type SideChatCommandDependencies = SideChatServices &
  Pick<
    RuntimeHandoffCommandDependencies,
    | "runnerId"
    | "withRootLock"
    | "waitForRuntimeStart"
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
  const starting = new Set<string>();

  const queued = (target: AgentSessionLiveRef) =>
    hasQueuedMessages(deps.delivery.listQueues, target);

  const launchUnderParentLock = (input: SideChatStart, id: string) =>
    Effect.gen(function* () {
      const { parent } = input;
      const owner = yield* deps.resolveOwner(parent);
      yield* waitForChatRuntimes(deps, owner);
      const source = {
        ...owner.active,
        runnerId: deps.runnerId,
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
      if (!accepted && !queued(ref)) {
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
      starting.add(key);
      const id = deps.newId();
      const saved = { workspaceId: parent.workspaceId, id };
      store.stage(id);
      return Effect.gen(function* () {
        const child = yield* launchUnderParentLock(input, id);
        const delivery = question ? yield* deliverQuestion(child, saved, question) : null;
        store.unstage(id);
        const current = question ? yield* store.get(saved) : child.sideChat;
        if (!current.used) yield* store.publish(saved);
        return { sideChat: current, delivery };
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            store.unstage(id);
            starting.delete(key);
          }),
        ),
        Effect.mapError(sideChatError),
      );
    });

  const discard = (input: SideChatDiscardUnused) =>
    Effect.gen(function* () {
      const chat = yield* store.get(input);
      if (chat.used) return;
      const child = childOwner(chat);
      const owner = yield* deps.resolveOwner(child);
      const ref = { runnerId: deps.runnerId, workspaceId: input.workspaceId, ...owner.active };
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
    discard,
    updateTitle,
    list: (scope: WorkspaceRef) => store.list(scope).pipe(Effect.mapError(sideChatError)),
    ...messageDelivery,
    inheritance: (chat: AgentChatRef, members: readonly AgentMessageTarget[]) =>
      Effect.gen(function* () {
        const row = yield* store.find(chat);
        return row ? { row, ...(yield* context.inherit(row, members)) } : null;
      }).pipe(Effect.mapError(sideChatError)),
  };
}

export type SideChatCommands = ReturnType<typeof createSideChatCommands>;
