import { liveSessionRefKey, toLiveSessionRef } from "./live-session-ref";
import { resolveOpenCodePendingApproval } from "./opencode-pending-approval-owner";
import { assertApprovalAllowed } from "./opencode-approval-authorization";
import { OpenCodeSessionRefIndex } from "./opencode-live-session-ref-index";
import type {
  OpencodeRuntimeSnapshotRead,
  OpencodeRuntimeSnapshotSource,
  OpencodeSessionContextUsage,
  OpencodeSessionRuntimeSignal,
} from "@openducktor/adapters-opencode-sdk";
import {
  type AgentSessionContextUsage,
  type AgentSessionLiveReadResult,
  type AgentSessionLiveRef,
  type AgentSessionLiveSnapshot,
  type RunnerWorkspaceRef,
  type RuntimeApprovalReplyOutcome,
} from "@openducktor/contracts";
import type { AgentEvent, AgentSessionSummary } from "@openducktor/core";
import type {
  AgentSessionLiveAdapterChange,
  AgentSessionLiveAdapterMutation,
} from "../../ports/agent-session-live-adapter-port";
import type { OpenCodeRuntimeInstance } from "./opencode-live-session-normalization";
import { refsEqual, toContextUsage } from "./opencode-live-session-normalization";
import {
  createOpenCodePendingRequestRouter,
  type OpenCodePendingRoute,
} from "./opencode-pending-request-router";
import { openCodeControlRef, toOpenCodeLiveSession } from "./opencode-live-session-control-summary";
import { applyOpenCodeSessionSources } from "./opencode-live-session-source-refresh";
import { applyOpenCodeSessionFault } from "./opencode-live-session-fault";
import { createOpenCodeSessionGoals } from "./opencode-live-session-goals";
import { createOpenCodeSessionBackground } from "./opencode-live-session-background";
import { createOpenCodePublishedSnapshots } from "./opencode-live-session-published";
import {
  openCodeActivityForPending,
  openCodeActivityFromEvent,
  openCodeLiveSnapshotsEqual,
  openCodeSessionAncestors,
  openCodeSessionTreeRefs,
  type OpenCodeLiveSession,
  parseOpenCodeLiveSnapshot,
  requireOpenCodeLiveSession,
  requireOpenCodeEventSession,
  withConfirmedStatus,
} from "./opencode-live-session-state-policy";
import {
  type OpenCodeSessionReadStart,
  OpenCodeSessionVersions,
} from "./opencode-live-session-versions";

export const createOpenCodeLiveSessionState = ({
  runtime,
  nextOccurrenceId,
  resolveWorkflowRolePolicy,
}: {
  readonly runtime: OpenCodeRuntimeInstance;
  readonly nextOccurrenceId: () => string;
  readonly resolveWorkflowRolePolicy: import("@openducktor/core").WorkflowRolePolicyResolver;
}) => {
  const sessionsByRef = new Map<string, OpenCodeLiveSession>();
  const published = createOpenCodePublishedSnapshots();
  const refsByExternalSessionId = new OpenCodeSessionRefIndex(runtime.runtimeId);
  const approvalContext = {
    sessionsByRef,
    refsByExternalSessionId,
    runtimeId: runtime.runtimeId,
    resolveWorkflowRolePolicy,
  };
  const contextUsageBySessionId = new Map<string, AgentSessionContextUsage>();
  const goals = createOpenCodeSessionGoals();
  const background = createOpenCodeSessionBackground();
  const versions = new OpenCodeSessionVersions();
  const pendingRequests = createOpenCodePendingRequestRouter({
    runtimeId: runtime.runtimeId,
    nextOccurrenceId,
  });

  const requireSession = requireOpenCodeLiveSession.bind(null, sessionsByRef, runtime.runtimeId);

  const commitSnapshot = (reported: OpenCodeLiveSession): AgentSessionLiveAdapterChange[] => {
    const session = { ...reported, snapshot: goals.apply(reported.snapshot) };
    const key = liveSessionRefKey(session.snapshot.ref);
    sessionsByRef.set(key, session);
    refsByExternalSessionId.set(session.snapshot.ref);
    const { contextUsage } = session.snapshot;
    if (contextUsage)
      contextUsageBySessionId.set(session.snapshot.ref.externalSessionId, contextUsage);
    else contextUsageBySessionId.delete(session.snapshot.ref.externalSessionId);
    const snapshot = background.apply(session.snapshot);
    if (!published.publish(key, snapshot)) return [];
    versions.snapshotChanged(session.snapshot.ref);
    return [{ type: "session_upsert", snapshot }];
  };

  /** A confirmed status makes the status of each runtime read in progress outdated. */
  const commitStatus = (session: OpenCodeLiveSession): AgentSessionLiveAdapterChange[] => {
    versions.statusConfirmed(session.snapshot.ref);
    return commitSnapshot(session);
  };

  const setContext = (
    externalSessionId: string,
    usage: OpencodeSessionContextUsage | null,
  ): AgentSessionLiveAdapterChange[] => {
    const contextUsage = usage === null ? null : toContextUsage(usage);
    const ref = refsByExternalSessionId.find(externalSessionId);
    if (!ref) {
      if (contextUsage) contextUsageBySessionId.set(externalSessionId, contextUsage);
      else contextUsageBySessionId.delete(externalSessionId);
      return [];
    }
    const session = requireSession(ref);
    if (openCodeLiveSnapshotsEqual(session.snapshot, { ...session.snapshot, contextUsage })) {
      versions.snapshotChanged(ref);
      return [];
    }
    const next = {
      ...session,
      snapshot: parseOpenCodeLiveSnapshot(
        { ...session.snapshot, contextUsage },
        "opencode-live-session.set-context",
      ),
    };
    return commitSnapshot(next);
  };

  /** Applies a goal change of the goal plugin, or the background work of a session tree. */
  const applyReport = (
    signal: Extract<OpencodeSessionRuntimeSignal, { type: "goal_updated" | "background_updated" }>,
  ): AgentSessionLiveAdapterChange[] => {
    if (signal.type === "goal_updated") goals.set(signal.externalSessionId, signal.goal);
    else background.set(signal.externalSessionId, signal);
    const ref = refsByExternalSessionId.find(signal.externalSessionId);
    return ref ? commitSnapshot(requireSession(ref)) : [];
  };

  const applyLoadedContext = (
    ref: AgentSessionLiveRef,
    usage: OpencodeSessionContextUsage | null,
    readStart: OpenCodeSessionReadStart,
  ) => {
    const session = sessionsByRef.get(liveSessionRefKey(ref));
    if (session?.snapshot.contextUsage || versions.readScope(ref, readStart) !== "session") {
      return { value: session?.snapshot.contextUsage ?? null, changes: [] };
    }
    if (!usage) {
      return { value: null, changes: [] };
    }
    const contextUsage = toContextUsage(usage);
    if (!session) {
      // The first snapshot of the session takes it. Another session can have the same external ID.
      contextUsageBySessionId.set(ref.externalSessionId, contextUsage);
      return { value: contextUsage, changes: [] };
    }
    return { value: contextUsage, changes: setContext(ref.externalSessionId, usage) };
  };

  const applyControlSummary = (
    scope: RunnerWorkspaceRef,
    summary: AgentSessionSummary,
    options: { readonly keepActivity?: boolean } = {},
  ): AgentSessionLiveAdapterChange[] => {
    const previous = sessionsByRef.get(liveSessionRefKey(openCodeControlRef(scope, summary)));
    const keepActivity = options.keepActivity === true && previous !== undefined;
    const session = toOpenCodeLiveSession({
      runtime,
      scope,
      summary,
      previous,
      contextUsage: contextUsageBySessionId.get(summary.externalSessionId),
      keepActivity,
    });
    return keepActivity ? commitSnapshot(session) : commitStatus(session);
  };

  const applyEvent = (
    ownerRef: AgentSessionLiveRef,
    event: AgentEvent,
  ): AgentSessionLiveAdapterChange[] => {
    requireSession(ownerRef);
    const session = requireOpenCodeEventSession({
      ownerRef,
      event,
      runtimeId: runtime.runtimeId,
      sessionsByRef,
      contextUsageBySessionId,
    });
    const ref = session.snapshot.ref;
    if (event.type === "approval_required") {
      const {
        type: _type,
        externalSessionId: _externalSessionId,
        timestamp: _timestamp,
        parentExternalSessionId: _parentExternalSessionId,
        childExternalSessionId: _childExternalSessionId,
        subagentCorrelationKey: _subagentCorrelationKey,
        ...nativeRequest
      } = event;
      const staged = pendingRequests.stageApproval(
        ref,
        nativeRequest,
        !!session.sessionScope?.subagent,
      );
      const next = {
        ...session,
        snapshot: parseOpenCodeLiveSnapshot(
          {
            ...withConfirmedStatus(session.snapshot),
            activity: "waiting_for_permission",
            pendingApprovals: [
              ...session.snapshot.pendingApprovals.filter(
                (candidate) => candidate.requestId !== staged.request.requestId,
              ),
              staged.request,
            ],
          },
          "opencode-live-session.set-approval",
        ),
      };
      pendingRequests.save(staged);
      return commitStatus(next);
    }
    if (event.type === "question_required") {
      const {
        type: _type,
        externalSessionId: _externalSessionId,
        timestamp: _timestamp,
        parentExternalSessionId: _parentExternalSessionId,
        childExternalSessionId: _childExternalSessionId,
        subagentCorrelationKey: _subagentCorrelationKey,
        ...nativeRequest
      } = event;
      const staged = pendingRequests.stageQuestion(ref, nativeRequest);
      const next = {
        ...session,
        snapshot: parseOpenCodeLiveSnapshot(
          {
            ...withConfirmedStatus(session.snapshot),
            activity: "waiting_for_question",
            pendingQuestions: [
              ...session.snapshot.pendingQuestions.filter(
                (candidate) => candidate.requestId !== staged.request.requestId,
              ),
              staged.request,
            ],
          },
          "opencode-live-session.set-question",
        ),
      };
      pendingRequests.save(staged);
      return commitStatus(next);
    }
    if (event.type === "approval_resolved" || event.type === "question_resolved") {
      const kind = event.type === "approval_resolved" ? "approval" : "question";
      const route = pendingRequests.findNative(ref, event.requestId, kind);
      if (!route) {
        return [];
      }
      const next: OpenCodeLiveSession = {
        ...session,
        snapshot: parseOpenCodeLiveSnapshot(
          {
            ...session.snapshot,
            pendingApprovals:
              kind === "approval"
                ? session.snapshot.pendingApprovals.filter(
                    (candidate) => candidate.requestId !== route.occurrenceId,
                  )
                : session.snapshot.pendingApprovals,
            pendingQuestions:
              kind === "question"
                ? session.snapshot.pendingQuestions.filter(
                    (candidate) => candidate.requestId !== route.occurrenceId,
                  )
                : session.snapshot.pendingQuestions,
          },
          "opencode-live-session.resolve-pending-input",
        ),
      };
      next.snapshot = parseOpenCodeLiveSnapshot(
        { ...next.snapshot, activity: openCodeActivityForPending(next) },
        "opencode-live-session.settle-pending-activity",
      );
      pendingRequests.complete(route);
      return commitSnapshot(next);
    }
    if (event.type === "assistant_part" && event.part.kind === "subagent") {
      // OpenCode can reject the tool before it creates a child. The parent is still replying.
      if (ref.externalSessionId === ownerRef.externalSessionId) return [];
      const runtimeActivity =
        event.part.status === "pending" || event.part.status === "running" ? "running" : "idle";
      return commitStatus({
        ...session,
        runtimeActivity,
        snapshot: parseOpenCodeLiveSnapshot(
          {
            ...withConfirmedStatus(session.snapshot),
            activity: openCodeActivityForPending({ ...session, runtimeActivity }),
            title: event.part.agent ?? event.part.description ?? session.snapshot.title,
          },
          "opencode-live-session.set-subagent",
        ),
      });
    }
    const runtimeActivity = openCodeActivityFromEvent(event);
    if (!runtimeActivity) {
      return [];
    }
    let next: OpenCodeLiveSession = {
      ...session,
      runtimeActivity,
      snapshot: withConfirmedStatus(session.snapshot),
    };
    if (event.type === "session_error" || event.type === "session_finished") {
      next = {
        ...next,
        snapshot: parseOpenCodeLiveSnapshot(
          { ...next.snapshot, pendingApprovals: [], pendingQuestions: [] },
          "opencode-live-session.settle-session",
        ),
      };
    }
    next = {
      ...next,
      snapshot: parseOpenCodeLiveSnapshot(
        { ...next.snapshot, activity: openCodeActivityForPending(next) },
        "opencode-live-session.set-activity",
      ),
    };
    if (event.type === "session_error" || event.type === "session_finished") {
      pendingRequests.removeSession(ref);
    }
    return commitStatus(next);
  };

  const requirePendingRoute = (
    ref: AgentSessionLiveRef,
    occurrenceId: string,
    kind: OpenCodePendingRoute["kind"],
  ): OpenCodePendingRoute => {
    requireSession(ref);
    return pendingRequests.require(ref, occurrenceId, kind);
  };

  const completePendingReply = (route: OpenCodePendingRoute): AgentSessionLiveAdapterChange[] => {
    const session = requireSession(route.ref);
    const next: OpenCodeLiveSession = {
      ...session,
      snapshot: parseOpenCodeLiveSnapshot(
        {
          ...session.snapshot,
          pendingApprovals:
            route.kind === "approval"
              ? session.snapshot.pendingApprovals.filter(
                  (request) => request.requestId !== route.occurrenceId,
                )
              : session.snapshot.pendingApprovals,
          pendingQuestions:
            route.kind === "question"
              ? session.snapshot.pendingQuestions.filter(
                  (request) => request.requestId !== route.occurrenceId,
                )
              : session.snapshot.pendingQuestions,
        },
        "opencode-live-session.complete-pending-reply",
      ),
    };
    next.snapshot = parseOpenCodeLiveSnapshot(
      { ...next.snapshot, activity: openCodeActivityForPending(next) },
      "opencode-live-session.complete-pending-activity",
    );
    if (!pendingRequests.complete(route)) {
      return [];
    }
    return commitSnapshot(next);
  };

  const dropSession = (ref: AgentSessionLiveRef): AgentSessionLiveAdapterChange[] => {
    const key = liveSessionRefKey(ref);
    const session = sessionsByRef.get(key);
    if (!session || !refsEqual(session.snapshot.ref, ref)) {
      return [];
    }
    sessionsByRef.delete(key);
    refsByExternalSessionId.delete(ref);
    versions.removed(ref);
    contextUsageBySessionId.delete(ref.externalSessionId);
    goals.set(ref.externalSessionId, null);
    published.remove(key);
    background.remove(ref.externalSessionId);
    pendingRequests.removeSession(ref);
    return [{ type: "session_removed", ref: toLiveSessionRef(ref) }];
  };

  const removeSession = (ref: AgentSessionLiveRef): AgentSessionLiveAdapterChange[] =>
    openCodeSessionTreeRefs(sessionsByRef.values(), ref)
      .reverse()
      .flatMap((candidate) => dropSession(candidate));

  return {
    resolvePendingApproval: (input: AgentSessionLiveRef & { requestId: string }) =>
      resolveOpenCodePendingApproval(input, requirePendingRoute, requireSession, (id) =>
        refsByExternalSessionId.find(id),
      ),
    listSnapshots: (): AgentSessionLiveSnapshot[] => published.list(),
    readSnapshot: (ref: AgentSessionLiveRef): AgentSessionLiveReadResult => published.read(ref),
    contextUsage: (ref: AgentSessionLiveRef): AgentSessionContextUsage | null =>
      sessionsByRef.get(liveSessionRefKey(ref))?.snapshot.contextUsage ?? null,
    readStart: (): OpenCodeSessionReadStart => versions.readStart(),
    invalidatePendingRequests: (): void => pendingRequests.clear(),
    admitSource: (source: OpencodeRuntimeSnapshotSource): AgentSessionLiveAdapterChange[] =>
      applyOpenCodeSessionSources({
        scope: { runnerId: source.runnerId, workspaceId: source.workspaceId },
        runtimeId: runtime.runtimeId,
        sources: [source],
        failures: [],
        sessions: sessionsByRef,
        contextUsageBySessionId,
        goals,
        pendingRequests,
        readScope: (ref) =>
          ref.externalSessionId === source.externalSessionId ? "session" : "none",
        commitStatus,
        commitSnapshot,
        removeSession: dropSession,
      }),
    setContext,
    applyReport,
    applyLoadedContext,
    applyControlSummary,
    applySessionSources: (
      scope: RunnerWorkspaceRef,
      read: OpencodeRuntimeSnapshotRead,
      readStart: OpenCodeSessionReadStart,
    ): AgentSessionLiveAdapterChange[] =>
      applyOpenCodeSessionSources({
        scope,
        runtimeId: runtime.runtimeId,
        sources: read.sources,
        failures: read.failures,
        sessions: sessionsByRef,
        contextUsageBySessionId,
        goals,
        pendingRequests,
        readScope: (ref) => versions.readScope(ref, readStart),
        commitStatus,
        commitSnapshot,
        removeSession: dropSession,
      }),
    applyEvent,
    requirePendingRoute,
    assertApprovalAllowed: (route: OpenCodePendingRoute, outcome: RuntimeApprovalReplyOutcome) =>
      assertApprovalAllowed({ ...approvalContext, route, outcome }),
    completePendingReply,
    removeSession,
    applySessionSignal: (
      signal: Extract<OpencodeSessionRuntimeSignal, { type: "session_fault" | "session_removed" }>,
    ): AgentSessionLiveAdapterMutation<void> => {
      const ref = refsByExternalSessionId.find(signal.externalSessionId);
      if (!ref) return { value: undefined, changes: [] };
      if (signal.type === "session_removed")
        return { value: undefined, changes: removeSession(ref) };
      // The task list of an ancestor includes the tasks of the session, so it is lost too.
      const ancestors = signal.backgroundTrackingLost
        ? openCodeSessionAncestors(sessionsByRef.values(), requireSession(ref))
        : [];
      if (signal.backgroundTrackingLost)
        for (const lost of [ref, ...ancestors.map((ancestor) => ancestor.snapshot.ref)])
          background.loseTracking(lost.externalSessionId, signal.message);
      const changes = applyOpenCodeSessionFault({
        signal,
        session: requireSession(ref),
        pendingRequests,
        commitSnapshot,
      });
      for (const ancestor of ancestors) changes.push(...commitSnapshot(ancestor));
      return { value: undefined, changes };
    },
    refForExternalSession: (externalSessionId: string): AgentSessionLiveRef | null =>
      refsByExternalSessionId.find(externalSessionId),
    release: (): AgentSessionLiveRef[] => {
      const refs = [...sessionsByRef.values()].map(({ snapshot }) =>
        toLiveSessionRef(snapshot.ref),
      );
      for (const ref of refs) {
        versions.removed(ref);
      }
      sessionsByRef.clear();
      published.clear();
      refsByExternalSessionId.clear();
      pendingRequests.clear();
      contextUsageBySessionId.clear();
      goals.clear();
      background.clear();
      return refs;
    },
  };
};
