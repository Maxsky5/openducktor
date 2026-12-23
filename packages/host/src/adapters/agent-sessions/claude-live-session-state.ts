import { liveSessionRefKey } from "./live-session-ref";
import {
  type AgentSessionContextUsage,
  type AgentSessionLiveRef,
  type AgentSessionLiveSnapshot,
  type RunnerWorkspaceRef,
  agentSessionLiveSnapshotSchema,
  agentSessionTranscriptEventSchema,
  isAgentSessionTranscriptEventType,
} from "@openducktor/contracts";
import {
  type AgentEvent,
  type AgentSessionSummary,
  toClientRepositoryScope,
} from "@openducktor/core";
import type {
  AgentSessionLiveAdapterChange,
  AgentSessionLiveAdapterMutation,
} from "../../ports/agent-session-live-adapter-port";
import type { ClaudeLiveEvent, ClaudeSessionContext } from "../claude/claude-agent-sdk-types";
import { createClaudeDeniedActions } from "./claude-live-session-denied-actions";
import { claudeSessionRef } from "../claude/claude-agent-sdk-utils";
import { createClaudeGoalProjection } from "./claude-live-session-goals";
import { createClaudeBackgroundTaskProjection } from "./claude-live-session-background-tasks";
import { activityForSummary } from "./claude-live-session-activity";
import {
  type ClaudePendingEvent,
  eventRef,
  inputActivity,
  sessionTree,
  readParent,
  subagentStartedAt,
  withPendingEvent,
} from "./claude-live-session-inputs";

type LoadedContextResult = AgentSessionLiveAdapterMutation<AgentSessionContextUsage | null>;
const cloneSnapshot = (snapshot: AgentSessionLiveSnapshot): AgentSessionLiveSnapshot =>
  agentSessionLiveSnapshotSchema.parse(snapshot);

/** Live projection of every session of one Claude runtime, across all repositories. */
export const createClaudeLiveSessionState = () => {
  const snapshotsByRef = new Map<string, AgentSessionLiveSnapshot>();
  const contextRevisionsByRef = new Map<string, number>();
  /** Usage that a read loaded before its session had a snapshot. The first snapshot takes it. */
  const loadedContextByRef = new Map<string, AgentSessionContextUsage>();
  const nativeActivityByRef = new Map<string, AgentSessionLiveSnapshot["activity"]>();
  const goals = createClaudeGoalProjection();
  const backgroundTasks = createClaudeBackgroundTaskProjection();
  const retiredSessionKeys = new Set<string>();
  const subagentOwnersByRef = new Map<
    string,
    { readonly messageId: string; readonly parentRefKey: string }
  >();
  const readSnapshot = (ref: AgentSessionLiveRef): AgentSessionLiveSnapshot | undefined =>
    snapshotsByRef.get(liveSessionRefKey(ref));
  const deniedActions = createClaudeDeniedActions();
  /** Commits the current snapshot of a session, when it still has one. */
  const commitRef = (ref: AgentSessionLiveRef): AgentSessionLiveAdapterChange[] => {
    const snapshot = readSnapshot(ref);
    return snapshot ? commitSnapshot(snapshot) : [];
  };

  /** Commits the snapshot and its ancestors. A shared `visited` commits each session once. */
  const commitSnapshot = (
    snapshot: AgentSessionLiveSnapshot,
    visited = new Set<string>(),
  ): AgentSessionLiveAdapterChange[] => {
    const changes: AgentSessionLiveAdapterChange[] = [];
    let current: AgentSessionLiveSnapshot | undefined = snapshot;
    while (current) {
      const key = liveSessionRefKey(current.ref);
      if (visited.has(key)) break;
      visited.add(key);
      const activity = inputActivity(
        current,
        snapshotsByRef.values(),
        nativeActivityByRef.get(key),
      );
      const projected = backgroundTasks.project(key, { ...current, activity });
      const parsed = cloneSnapshot(deniedActions.project(key, goals.project(key, projected)));
      const previous = snapshotsByRef.get(key);
      snapshotsByRef.set(key, parsed);
      if (!previous || JSON.stringify(previous) !== JSON.stringify(parsed)) {
        changes.push({ type: "session_upsert", snapshot: parsed });
      }
      current = readParent(parsed, readSnapshot);
    }
    return changes;
  };

  const ensureSnapshot = (
    session: ClaudeSessionContext,
    ref: AgentSessionLiveRef,
    timestamp: string,
  ): AgentSessionLiveSnapshot => {
    const current = readSnapshot(ref);
    if (current) {
      return current;
    }
    const isRoot = ref.externalSessionId === session.externalSessionId;
    const snapshot: AgentSessionLiveSnapshot = {
      ref,
      activity: session.activity === "idle" ? "idle" : "running",
      title: isRoot ? (session.summary.title ?? "Claude session") : "Claude subagent",
      startedAt: isRoot ? session.startedAt : timestamp,
      pendingApprovals: [],
      pendingQuestions: [],
      contextUsage: loadedContextByRef.get(liveSessionRefKey(ref)) ?? null,
    };
    if (session.summary.sessionAssociation.kind === "repository") {
      snapshot.repositoryScope = toClientRepositoryScope(session.summary.sessionAssociation);
    }
    if (isRoot && session.foregroundTurnActive !== undefined) {
      snapshot.foregroundTurnActive = session.foregroundTurnActive;
    }
    if (!isRoot) {
      snapshot.parentExternalSessionId = session.externalSessionId;
    }
    nativeActivityByRef.set(liveSessionRefKey(ref), snapshot.activity);
    return snapshot;
  };

  const removeSnapshot = (ref: AgentSessionLiveRef): AgentSessionLiveAdapterChange[] => {
    const key = liveSessionRefKey(ref);
    retiredSessionKeys.add(key);
    goals.set(key, null);
    backgroundTasks.removeSession(key);
    contextRevisionsByRef.delete(key);
    loadedContextByRef.delete(key);
    nativeActivityByRef.delete(key);
    subagentOwnersByRef.delete(key);
    deniedActions.remove(key);
    if (!snapshotsByRef.delete(key)) {
      return [];
    }
    return [{ type: "session_removed", ref }];
  };

  const removeSessionTree = (ref: AgentSessionLiveRef): AgentSessionLiveAdapterChange[] => {
    const snapshot = readSnapshot(ref);
    if (!snapshot) return removeSnapshot(ref);
    const parent = readParent(snapshot, readSnapshot);
    const changes = sessionTree(snapshot, snapshotsByRef.values()).flatMap((child) =>
      removeSnapshot(child.ref),
    );
    if (parent) changes.push(...commitSnapshot(parent));
    return changes;
  };

  const applyPendingEvent = (
    session: ClaudeSessionContext,
    event: ClaudePendingEvent,
  ): AgentSessionLiveAdapterChange[] => {
    const ref = eventRef(session, event);
    const snapshot = { ...ensureSnapshot(session, ref, event.timestamp) };
    if (event.parentExternalSessionId)
      snapshot.parentExternalSessionId = event.parentExternalSessionId;
    // A request that blocks the reply keeps the session running until its answer.
    if (
      event.type === "approval_required" ||
      (event.type === "question_required" && event.blocking !== false)
    )
      nativeActivityByRef.set(liveSessionRefKey(ref), "running");
    return commitSnapshot(withPendingEvent(snapshot, event));
  };

  const applySubagentPart = (
    session: ClaudeSessionContext,
    event: Extract<AgentEvent, { type: "assistant_part" }>,
  ): AgentSessionLiveAdapterChange[] => {
    if (event.part.kind !== "subagent" || !event.part.externalSessionId) {
      return [];
    }
    const ref = eventRef(session, { externalSessionId: event.part.externalSessionId });
    const current = ensureSnapshot(session, ref, event.timestamp);
    const running = event.part.status === "pending" || event.part.status === "running";
    const previousParent = readParent(current, readSnapshot);
    nativeActivityByRef.set(liveSessionRefKey(ref), running ? "running" : "idle");
    const changes = commitSnapshot({
      ...current,
      pendingApprovals: running ? current.pendingApprovals : [],
      pendingQuestions: running ? current.pendingQuestions : [],
      title: event.part.agent ?? event.part.description ?? current.title,
      startedAt: subagentStartedAt(event.part, current.startedAt),
      parentExternalSessionId: event.externalSessionId,
    });
    if (previousParent && previousParent.ref.externalSessionId !== event.externalSessionId) {
      changes.push(...commitSnapshot(previousParent));
    }
    subagentOwnersByRef.set(liveSessionRefKey(ref), {
      messageId: event.part.messageId,
      parentRefKey: liveSessionRefKey(eventRef(session, event)),
    });
    return changes;
  };

  const applyEvent = (
    session: ClaudeSessionContext,
    event: ClaudeLiveEvent,
  ): AgentSessionLiveAdapterChange[] => {
    if (event.type === "runtime_slash_commands_changed") {
      return [
        {
          type: "slash_command_catalog_updated",
          runnerId: session.input.runnerId,
          workspaceId: session.input.workspaceId,
          runtimeKind: "claude",
          workingDirectory: session.input.workingDirectory,
          catalog: event.catalog,
        },
      ];
    }
    const ref = eventRef(session, event);
    const key = liveSessionRefKey(ref);
    if (event.type === "session_goal_updated") {
      // A restore reads the goal before the resume summary admits the session again.
      // A restored goal can arrive before the resume ends the retirement, so the goal stays.
      goals.set(key, event.goal, event.clearing === true);
      if (retiredSessionKeys.has(key)) return [];
      const current = readSnapshot(ref);
      return current ? commitSnapshot(current) : [];
    }
    if (
      retiredSessionKeys.has(liveSessionRefKey(claudeSessionRef(session))) ||
      retiredSessionKeys.has(key)
    ) {
      return [];
    }
    if (event.type === "session_prompt_suggestion") {
      return [{ type: "composer_prediction", ref, text: event.suggestion }];
    }
    if (event.type === "session_background_tasks_updated") {
      const sessions = new Map(
        event.sessions.map((tasks) => [liveSessionRefKey(eventRef(session, tasks)), tasks]),
      );
      // Background work changes no input state of an ancestor, so each session commits once.
      const visited = new Set<string>();
      return backgroundTasks.set(key, sessions).flatMap((changedKey) => {
        const snapshot = snapshotsByRef.get(changedKey);
        return snapshot ? commitSnapshot(snapshot, visited) : [];
      });
    }
    if (event.type === "session_context_error") {
      if (event.statusUnavailable) {
        const changes: AgentSessionLiveAdapterChange[] = [];
        backgroundTasks.clearTree(liveSessionRefKey(claudeSessionRef(session)));
        const root = ensureSnapshot(session, claudeSessionRef(session), event.timestamp);
        const affected = sessionTree(root, snapshotsByRef.values());
        for (const snapshot of affected) {
          const unavailableSnapshot = {
            ...snapshot,
            statusUnavailableReason: event.message,
            pendingApprovals: [],
            pendingQuestions: [],
          };
          delete unavailableSnapshot.foregroundTurnActive;
          changes.push(...commitSnapshot(unavailableSnapshot), {
            type: "fault",
            runnerId: ref.runnerId,
            workspaceId: ref.workspaceId,
            operation: "claude-live-session.termination",
            message: event.message,
            ref: snapshot.ref,
            statusUnavailable: true,
          });
        }
        return changes;
      }
      return [
        {
          type: "fault",
          runnerId: ref.runnerId,
          workspaceId: ref.workspaceId,
          operation: "claude-live-session.load-context",
          message: event.message,
          ref,
        },
      ];
    }
    if (
      event.type === "approval_required" ||
      event.type === "approval_resolved" ||
      event.type === "question_required" ||
      event.type === "question_resolved"
    ) {
      return applyPendingEvent(session, event);
    }
    const snapshot = ensureSnapshot(session, ref, event.timestamp);
    const changes: AgentSessionLiveAdapterChange[] = [];
    if (event.type === "session_context_updated") {
      contextRevisionsByRef.set(key, (contextRevisionsByRef.get(key) ?? 0) + 1);
      const contextUsage: NonNullable<AgentSessionLiveSnapshot["contextUsage"]> = {
        totalTokens: event.totalTokens,
      };
      if (event.contextWindow !== undefined) {
        contextUsage.contextWindow = event.contextWindow;
      }
      return commitSnapshot({
        ...snapshot,
        contextUsage,
      });
    }
    if (event.type === "session_policy_notice") {
      const { messageId, message, timestamp } = event;
      changes.push(
        ...commitSnapshot({ ...snapshot, policyNotice: { messageId, message, timestamp } }),
      );
    } else if (
      event.type === "transcript_retracted" &&
      snapshot.policyNotice &&
      event.messageIds.includes(snapshot.policyNotice.messageId)
    ) {
      const nextSnapshot = { ...snapshot };
      delete nextSnapshot.policyNotice;
      changes.push(...commitSnapshot(nextSnapshot));
    } else if (event.type === "session_status") {
      let activity: AgentSessionLiveSnapshot["activity"] = "idle";
      if (event.status.type === "busy") activity = "running";
      else if (event.status.type === "retry") activity = "retrying";
      nativeActivityByRef.set(key, activity);
      const next = { ...snapshot };
      delete next.statusUnavailableReason;
      if (event.foregroundTurnActive !== undefined)
        next.foregroundTurnActive = event.foregroundTurnActive;
      changes.push(...commitSnapshot(next));
    } else if (event.type === "session_idle") {
      nativeActivityByRef.set(key, "idle");
      if (event.externalSessionId === session.externalSessionId) backgroundTasks.clearSession(key);
      const next = { ...snapshot, foregroundTurnActive: false };
      delete next.statusUnavailableReason;
      changes.push(...commitSnapshot(next));
    } else if (event.type === "assistant_part") {
      changes.push(...applySubagentPart(session, event));
    }
    const denied = deniedActions.applyEvent(session, snapshot.ref, event);
    if (denied.offered) changes.push(...commitSnapshot(readSnapshot(snapshot.ref) ?? snapshot));

    if (isAgentSessionTranscriptEventType(event.type)) {
      changes.push({
        type: "transcript_event",
        event: agentSessionTranscriptEventSchema.parse({ ...denied.event, sessionRef: ref }),
      });
    }
    if (event.type === "transcript_retracted") {
      const messageIds = new Set(event.messageIds);
      for (const [childRefKey, owner] of subagentOwnersByRef) {
        if (owner.parentRefKey !== key || !messageIds.has(owner.messageId)) {
          continue;
        }
        const childSnapshot = snapshotsByRef.get(childRefKey);
        if (childSnapshot) {
          changes.push(...removeSessionTree(childSnapshot.ref));
        } else {
          subagentOwnersByRef.delete(childRefKey);
        }
      }
    }
    if (event.type === "session_finished") {
      changes.push(...removeSessionTree(claudeSessionRef(session)));
    }
    return changes;
  };

  return {
    applyEvent,
    applyPendingResolution: (
      session: ClaudeSessionContext,
      event: Extract<AgentEvent, { type: "approval_resolved" | "question_resolved" }>,
    ) => {
      const previous = new Map(snapshotsByRef);
      const previousActivity = new Map(nativeActivityByRef);
      const changes = applyPendingEvent(session, event);
      return {
        changes,
        rollback: () => {
          for (const change of changes) {
            if (change.type !== "session_upsert") continue;
            const key = liveSessionRefKey(change.snapshot.ref);
            const snapshot = previous.get(key);
            if (snapshot) snapshotsByRef.set(key, snapshot);
            else snapshotsByRef.delete(key);
            const activity = previousActivity.get(key);
            if (activity) nativeActivityByRef.set(key, activity);
            else nativeActivityByRef.delete(key);
          }
        },
      } satisfies {
        changes: AgentSessionLiveAdapterChange[];
        rollback: () => void;
      };
    },
    applyLoadedContext: (
      ref: AgentSessionLiveRef,
      contextUsage: AgentSessionContextUsage | null,
      expectedRevision: number,
    ): LoadedContextResult => {
      const snapshot = readSnapshot(ref);
      const key = liveSessionRefKey(ref);
      const current = (contextRevisionsByRef.get(key) ?? 0) === expectedRevision;
      if (current && contextUsage && !snapshot) loadedContextByRef.set(key, contextUsage);
      if (
        !current ||
        !contextUsage ||
        !snapshot ||
        JSON.stringify(snapshot.contextUsage) === JSON.stringify(contextUsage)
      ) {
        return { value: snapshot?.contextUsage ?? contextUsage, changes: [] };
      }
      return {
        value: contextUsage,
        changes: commitSnapshot({ ...snapshot, contextUsage }),
      };
    },
    contextRevision: (ref: AgentSessionLiveRef): number =>
      contextRevisionsByRef.get(liveSessionRefKey(ref)) ?? 0,
    listSnapshots: (): AgentSessionLiveSnapshot[] =>
      [...snapshotsByRef.values()].map(cloneSnapshot),
    readSnapshot: (ref: AgentSessionLiveRef) => {
      const snapshot = readSnapshot(ref);
      return snapshot
        ? ({ type: "live", session: cloneSnapshot(snapshot) } as const)
        : ({ type: "missing", ref } as const);
    },
    beginDeniedActionAllow: (ref: AgentSessionLiveRef, callId: string) => {
      const value = deniedActions.begin(ref, callId);
      return { value, changes: value === "accepted" ? commitRef(ref) : [] };
    },
    settleDeniedActionAllow: (ref: AgentSessionLiveRef, callId: string, failure?: string) =>
      deniedActions.settle(ref, callId, failure) ? commitRef(ref) : [],
    release: (): AgentSessionLiveRef[] => {
      const refs = [...snapshotsByRef.values()].map((snapshot) => snapshot.ref);
      deniedActions.clear();
      snapshotsByRef.clear();
      goals.clear();
      backgroundTasks.clear();
      contextRevisionsByRef.clear();
      loadedContextByRef.clear();
      nativeActivityByRef.clear();
      retiredSessionKeys.clear();
      subagentOwnersByRef.clear();
      return refs;
    },
    reactivateSession: (ref: AgentSessionLiveRef): void => {
      retiredSessionKeys.delete(liveSessionRefKey(ref));
    },
    removeSession: removeSessionTree,
    /** Summaries carry no workspace, so the caller passes the workspace of the request. */
    applyControlSummary: (
      { runnerId, workspaceId }: RunnerWorkspaceRef,
      summary: AgentSessionSummary,
      options: {
        readonly parentExternalSessionId?: string;
        readonly keepActivity?: boolean;
      } = {},
    ): AgentSessionLiveAdapterChange[] => {
      const ref: AgentSessionLiveRef = {
        runnerId,
        workspaceId,
        runtimeKind: "claude",
        workingDirectory: summary.workingDirectory,
        externalSessionId: summary.externalSessionId,
      };
      const key = liveSessionRefKey(ref);
      retiredSessionKeys.delete(key);
      const current = readSnapshot(ref);
      let activity = activityForSummary(summary.status);
      if (options.keepActivity && current) {
        activity = current.activity;
      } else {
        nativeActivityByRef.set(key, activity);
      }
      const nextSnapshot: AgentSessionLiveSnapshot = {
        ref,
        activity,
        title: summary.title ?? current?.title ?? "Claude session",
        startedAt: summary.startedAt,
        pendingApprovals: current?.pendingApprovals ?? [],
        pendingQuestions: current?.pendingQuestions ?? [],
        contextUsage: current?.contextUsage ?? loadedContextByRef.get(key) ?? null,
      };
      if (options.keepActivity && current) {
        if (current.foregroundTurnActive !== undefined)
          nextSnapshot.foregroundTurnActive = current.foregroundTurnActive;
        if (current.statusUnavailableReason !== undefined)
          nextSnapshot.statusUnavailableReason = current.statusUnavailableReason;
      }
      if (summary.sessionAssociation.kind === "repository") {
        nextSnapshot.repositoryScope = toClientRepositoryScope(summary.sessionAssociation);
      }
      if (current?.policyNotice) {
        nextSnapshot.policyNotice = current.policyNotice;
      }
      if (options.parentExternalSessionId) {
        nextSnapshot.parentExternalSessionId = options.parentExternalSessionId;
      }
      return commitSnapshot(nextSnapshot);
    },
  };
};
