import {
  resolveRuntimeProfileId,
  type AgentChatRef,
  type AgentMessageTarget,
  type AgentSessionRecord,
  type SideChatStart,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { agentSessionRefsEqual } from "@openducktor/core";
import { Clock, Effect } from "effect";
import type { SideChatCopy } from "../../ports/side-chat-store-port";
import { resolveRuntimeOwnershipScopeInCatalog } from "../workspaces/workspace-session-import-owners";
import { runnerWorkspaceScopeOf } from "./runner-workspace-scope";
import { handoffChatKey } from "./runtime-handoff-result";
import { hasBlockingInput, hasForegroundTurn } from "./session-foreground-readiness";
import type { SideChatCommandDependencies } from "./side-chat-commands";
import {
  type createSideChatContext,
  invalidSideChat,
  nativeMember,
  noContext,
} from "./side-chat-context";
import { sideChatRange, sideChatTurnBoundary } from "./side-chat-history";

const stale = () =>
  invalidSideChat("The source session changed. Reopen it before starting a side chat.");

export function createSideChatLauncher(
  deps: SideChatCommandDependencies,
  context: ReturnType<typeof createSideChatContext>,
) {
  const { store, runtime } = deps;

  // Recheck the active member after acquiring the parent lock.
  const requireParent = (input: SideChatStart, source: AgentMessageTarget) =>
    Effect.gen(function* () {
      const { parent, expectedActive } = input;
      const { workspaceId } = parent;
      const checkout = runnerWorkspaceScopeOf(source);
      const owner = yield* deps.resolveOwner(parent);
      yield* owner.requireWritable;
      const { active, record } = owner;
      const runtimeProfileId = resolveRuntimeProfileId(active.runtimeKind, active.runtimeProfileId);
      if (
        !record ||
        record.runnerId !== source.runnerId ||
        !agentSessionRefsEqual({ ...active, ...checkout }, { ...expectedActive, ...checkout }) ||
        (expectedActive.runtimeProfileId && expectedActive.runtimeProfileId !== runtimeProfileId) ||
        deps.hasPendingHandoff(parent)
      )
        return yield* stale();
      if (yield* store.find(parent))
        return yield* invalidSideChat("Side chats cannot start side chats.");
      for (const queue of deps.delivery.listQueues(checkout)) {
        if (!queue.entries.length || queue.target.sessionScope.workspaceId !== workspaceId)
          continue;
        const linked = yield* store.findBySession({ ...queue.target, workspaceId });
        if (
          linked &&
          !linked.firstMessageId &&
          handoffChatKey(linked.parent) === handoffChatKey(parent)
        )
          return yield* invalidSideChat(
            "Resolve the pending side chat delivery before starting another side chat.",
          );
      }
      const systemPrompt = yield* owner.prepareSend;
      const live = yield* runtime.read({ ...active, ...checkout });
      if (
        live.type === "live" &&
        (live.session.parentExternalSessionId || live.session.statusUnavailableReason)
      )
        return yield* stale();

      return { parent, source, owner, record, runtimeProfileId, systemPrompt, live, checkout };
    });
  type Parent = Effect.Success<ReturnType<typeof requireParent>>;

  const selectContext = ({ parent, owner, record, live, runtimeProfileId, checkout }: Parent) =>
    Effect.gen(function* () {
      const { active, scope } = owner;

      const running =
        live.type === "live" && (hasForegroundTurn(live.session) || hasBlockingInput(live.session));
      const segments = yield* context.readSegments(parent, owner);
      const latest = segments.at(-1);
      if (!latest) return yield* stale();
      const turns = yield* deps.turns.listTurns(active);
      const selectedModel =
        record.selectedModel ??
        (live.type === "live" ? live.session.model : undefined) ??
        turns.at(-1)?.model;
      if (!selectedModel)
        return yield* invalidSideChat("Select a model before starting a side chat.");
      const model = { ...selectedModel, runtimeKind: active.runtimeKind, runtimeProfileId };
      const boundary = sideChatTurnBoundary(
        latest.messages,
        turns,
        running,
        owner.links.length > 0,
      );
      if (
        !boundary.acceptedMessageId &&
        !segments.some((segment) =>
          segment.messages.some((m) => m.role === "user" && m.state === "read"),
        )
      )
        return yield* invalidSideChat("Send a first message before you start a side chat.");
      const hasUnreadInput = latest.messages.some((m) => m.role === "user" && m.state !== "read");
      if (!owner.links.length && boundary.acceptedMessageId && !hasUnreadInput) {
        const fork = yield* deps.sideChatFork({
          ...active,
          ...checkout,
          runtimeProfileId,
          sessionScope: scope,
          active: running,
          lastCompleted: boundary.lastCompleted,
          completedTurnEndId: boundary.completedTurnEndId,
          acceptedMessageId: boundary.acceptedMessageId,
        });
        if (fork) return { model, fork, range: null };
      }
      latest.messages = boundary.messages;
      const range = sideChatRange(segments, deps.digestPrefix);
      if (!range) return yield* noContext();
      range.history.partialHistory ||= owner.links.some((link) => link.partialHistory);
      return { model, fork: null, range };
    });
  type StartContext = Effect.Success<ReturnType<typeof selectContext>>;

  const startRuntime = (
    { parent, source, owner, record, systemPrompt, runtimeProfileId, checkout }: Parent,
    { model, fork }: StartContext,
  ) =>
    Effect.gen(function* () {
      const { workspaceId } = parent;
      const { active, scope } = owner;
      const mcp = record.mcpServerOverrides
        ? yield* deps.sessionMcp.resolveStrict({
            workspaceId,
            runtimeKind: active.runtimeKind,
            runtimeProfileId,
            sessionDirectory: active.workingDirectory,
            overrides: record.mcpServerOverrides,
            inheritedOverrides: record.mcpServerOverrides,
          })
        : null;
      const rolePolicy =
        scope.kind === "workflow"
          ? yield* deps.readWorkflowRolePolicy({
              ...scope,
              externalSessionId: source.externalSessionId,
            })
          : undefined;
      const options = {
        ...checkout,
        rolePolicy,
        runtimeKind: active.runtimeKind,
        runtimeProfileId,
        workingDirectory: active.workingDirectory,
        sessionScope: scope.kind === "repository" ? { ...scope, title: "Side chat" } : scope,
        systemPrompt,
        model,
        mcpPlan: mcp?.plan,
        preLaunchMcpNotices: mcp?.notices,
      };
      const catalog = yield* deps.settings.getWorkspaceCatalog();
      const saved = catalog.openWorkspaces.find(
        (item) => item.workspaceId === workspaceId,
      )?.checkout;
      if (!saved || saved.runnerId !== source.runnerId) return yield* stale();
      const ownershipScope = yield* resolveRuntimeOwnershipScopeInCatalog(
        deps.checkoutReads,
        catalog,
        { workspaceId, repoPath: saved.repoPath },
      );
      const started = yield* fork
        ? deps.creation.forkSession({
            ...options,
            parentExternalSessionId: source.externalSessionId,
            sourceWorkingDirectory: source.workingDirectory,
            ...fork,
          })
        : deps.creation.startSession(options);
      if (started.externalSessionId === source.externalSessionId)
        return yield* invalidSideChat(
          "The runtime returned the parent session. No side chat was created.",
        );
      const member = { ...nativeMember(started), runtimeProfileId };
      const ref = { ...checkout, ...member };

      return {
        started,
        member,
        ref,
        ownershipScope,
        mcpServerOverrides: mcp?.effectiveOverrides,
      };
    });
  type Child = Effect.Success<ReturnType<typeof startRuntime>>;

  const saveChild = (
    { parent, source, owner, record }: Parent,
    { model, range }: StartContext,
    { started, member, ref, ownershipScope, mcpServerOverrides }: Child,
    id: string,
    question: SideChatStart["question"],
  ) =>
    Effect.gen(function* () {
      const { workspaceId } = parent;
      const { scope } = owner;
      if (
        started.status !== "idle" ||
        started.runnerId !== source.runnerId ||
        started.runtimeKind !== source.runtimeKind ||
        started.workingDirectory !== source.workingDirectory
      )
        return yield* invalidSideChat(
          "The runtime did not create an idle side chat in the selected checkout.",
        );
      const target: AgentMessageTarget = {
        ...ref,
        sessionScope: scope.kind === "workflow" ? scope : { kind: "repository", workspaceId },
      };
      let copy: SideChatCopy | undefined;
      if (range) {
        const { partialHistory } = question
          ? range.history
          : yield* context.prepare(target, model, [], range.history, id);
        copy = { context: range.context, partialHistory };
      }
      const now = yield* Clock.currentTimeMillis;
      const child: AgentChatRef =
        parent.kind === "workspace_session"
          ? { ...parent, sessionId: id }
          : { ...parent, first: member };
      const settings = { runnerId: started.runnerId, selectedModel: model, mcpServerOverrides };
      const session: WorkspaceSession | AgentSessionRecord =
        "executionTarget" in record
          ? {
              id,
              externalSessionId: member.externalSessionId,
              runtimeKind: member.runtimeKind,
              runtimeProfileId: member.runtimeProfileId,
              ...settings,
              executionTarget: record.executionTarget,
              targetBranch: record.targetBranch,
              roleSnapshot: record.roleSnapshot,
              manualTitle: null,
              generatedTitle: "Side chat",
              createdAt: now,
              updatedAt: now,
              archivedAt: null,
            }
          : { ...member, ...settings, role: record.role, startedAt: started.startedAt };
      const sideChat = yield* store.create({
        id,
        parent,
        child,
        session,
        ownershipScope,
        copy,
      });
      return { sideChat, target, ref };
    });

  return (input: SideChatStart, id: string, source: AgentMessageTarget) =>
    Effect.scoped(
      Effect.gen(function* () {
        const parent = yield* requireParent(input, source);
        const selection = yield* selectContext(parent);
        const child = yield* startRuntime(parent, selection);
        return yield* saveChild(parent, selection, child, id, input.question).pipe(
          Effect.catch((cause) =>
            runtime.releaseSession(child.ref).pipe(Effect.andThen(Effect.fail(cause))),
          ),
        );
      }),
    );
}
