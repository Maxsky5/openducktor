import {
  SESSION_SNOOZE_FUTURE_TIME_MESSAGE,
  type AgentChatRef,
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveRef,
  type ExternalTaskSyncEvent,
  type NotificationSessionIdentity,
  type SessionSnooze,
  type SessionSnoozeSet,
  type SessionSnoozeWake,
  type WorkspaceRef,
  type WorkspaceSession,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { Cause, Clock, Deferred, Effect, Exit, FiberSet, Scope } from "effect";
import { handoffChatKey, parseHandoffChatKey } from "../../domain/handoff-chat-key";
import { causeMessage, errorMessage, HostValidationError } from "../../effect/host-errors";
import { createSerialGate } from "../../effect/serial-gate";
import {
  checkoutCandidates,
  onlineCheckoutIds,
  type RunnerRegistryPort,
} from "../../ports/runner-registry-port";
import type { SessionSnoozeStorePort } from "../../ports/session-snooze-store-port";
import type { SettingsConfigError } from "../../ports/settings-config-port";
import { observeOnlineRunner } from "../runners/observe-online-runner";
import type { AgentSessionLiveStateService } from "./agent-session-live-state-service.types";
import { liveEnvelopeWorkspaceId } from "./live-envelope-workspace";
import { snoozeFamilyOf } from "./session-snooze-attention";
import {
  createSnoozeWatch,
  readSnoozedConversations,
  type SnoozeConversationReads,
  type SnoozeWatch,
} from "./session-snooze-watch";

/** The longest wait between two checks of the wake times. A system sleep delays a wake by at most this time. */
const CHECK_INTERVAL_MS = 60_000;

type SnoozeChanged = Extract<AgentSessionLiveEnvelope, { type: "session_snooze_changed" }>;

export type SnoozeFailureKind = "watch" | "wake";

type CheckRead = "families" | "saved" | "runner";
/** A check with a later read does all the work of a check with an earlier read. */
const CHECK_READS: readonly CheckRead[] = ["families", "saved", "runner"];

/** The ended snooze of a timed wake, for the **Snooze ended** notification. */
export type SnoozeEnded = {
  chat: AgentChatRef;
  wakeAt: number;
  /** The active native session of the conversation, which **Open** opens. */
  session: NotificationSessionIdentity;
};

type Dependencies = SnoozeConversationReads & {
  store: SessionSnoozeStorePort;
  live: Pick<AgentSessionLiveStateService, "attach">;
  registry: RunnerRegistryPort;
  listOpenWorkspaceIds: () => Effect.Effect<string[], SettingsConfigError>;
  publish: (envelope: SnoozeChanged) => void;
  /** Sends **Snooze ended**. A closed workspace sends nothing. */
  notifySnoozeEnded: (workspaceId: string, ended: SnoozeEnded) => void;
  /**
   * Reports a failure of the snoozes of a workspace: of its watch, which wakes early, or of a
   * timed wake. `null` clears it.
   */
  reportHealth: (workspaceId: string, kind: SnoozeFailureKind, message: string | null) => void;
};

/** The conversation of a key, without the fields that the key does not keep. */
const keyedChat = (chat: AgentChatRef) => parseHandoffChatKey(handoffChatKey(chat));

const healthMessage = (prefix: string, detail: string) => `${prefix} ${detail}`.slice(0, 1000);

/**
 * Owns the session snoozes: saves them, ends each one at its wake time, ends it early when its
 * conversation needs the user, and ends it when the conversation leaves the session list. It
 * changes no task, session record, transcript, queue, or runtime.
 */
export const createSessionSnoozeService = (deps: Dependencies) => {
  const { store } = deps;
  /** Every snooze of the host by conversation key, also of closed workspaces. */
  const snoozes = new Map<string, SessionSnooze>();
  const watches = new Map<string, SnoozeWatch>();
  /** The workspaces with a reported failure of each kind, so a later success clears the report. */
  const failed = {
    watch: new Set<string>(),
    wake: new Set<string>(),
  } satisfies Record<SnoozeFailureKind, Set<string>>;
  /** The read of the check that waits in the lane of each workspace. Later requests join it. */
  const queuedChecks = new Map<string, CheckRead>();
  /** A task mutation reports its event twice: before and after it reads the task snapshots. */
  let lastTaskEventId: string | null = null;
  // One lane for each workspace keeps the saved snoozes and this index in the same order.
  const gate = createSerialGate();
  const scope = Scope.makeUnsafe();
  let open = new Set<string>();
  let run: (<A, E>(effect: Effect.Effect<A, E>) => void) | null = null;
  let stopped = false;
  let timerChange = Deferred.makeUnsafe<void>();

  const changeTimer = () => {
    const previous = timerChange;
    timerChange = Deferred.makeUnsafe<void>();
    Deferred.doneUnsafe(previous, Effect.void);
  };
  const reportFailure = (workspaceId: string, kind: SnoozeFailureKind, message: string) => {
    failed[kind].add(workspaceId);
    deps.reportHealth(workspaceId, kind, message);
  };
  const clearFailure = (workspaceId: string, kind: SnoozeFailureKind) => {
    if (failed[kind].delete(workspaceId)) deps.reportHealth(workspaceId, kind, null);
  };
  /** Runs a change of the watch of a workspace. A failure stays reported until a check succeeds. */
  const background = (workspaceId: string, prefix: string, effect: Effect.Effect<void, unknown>) =>
    run?.(
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.sync(() =>
                reportFailure(workspaceId, "watch", healthMessage(prefix, causeMessage(cause))),
              ),
        ),
      ),
    );
  const snoozesOf = (workspaceId: string) =>
    [...snoozes.values()].filter(({ chat }) => chat.workspaceId === workspaceId);

  /** Watches each open workspace that has a snooze, and stops watching the others. */
  const syncWatches = () => {
    const wanted = new Set([...snoozes.values()].map(({ chat }) => chat.workspaceId));
    for (const workspaceId of watches.keys())
      if (!wanted.has(workspaceId) || !open.has(workspaceId)) {
        watches.delete(workspaceId);
        clearFailure(workspaceId, "watch");
      }
    for (const workspaceId of wanted)
      if (open.has(workspaceId) && !watches.has(workspaceId)) {
        watches.set(workspaceId, createSnoozeWatch());
        queueCheck(workspaceId, "runner");
      }
  };
  const watchFailure = "Snoozed sessions do not wake early in this workspace. Reopen it.";

  const publishChange = (
    runnerId: string,
    chat: AgentChatRef,
    snooze: SessionSnooze | null,
    timedWake = false,
  ) =>
    deps.publish({
      type: "session_snooze_changed",
      runnerId,
      workspaceId: chat.workspaceId,
      chat,
      snooze,
      ...(timedWake && { timedWake: true }),
    });

  /** Ends a snooze in the lane of its workspace. Returns the deleted snooze, or null. */
  const endLocked = (chat: AgentChatRef, timedWake: boolean) =>
    Effect.gen(function* () {
      const key = handoffChatKey(chat);
      const known = snoozes.get(key);
      const checkouts = yield* checkoutCandidates(deps.registry, chat.workspaceId);
      const removed = yield* store.remove(chat);
      snoozes.delete(key);
      watches.get(chat.workspaceId)?.forget(key);
      syncWatches();
      // A task or chat delete can delete the row first. The clients still drop the snooze.
      const ended = removed ?? known;
      if (ended)
        for (const { runnerId } of checkouts) publishChange(runnerId, ended.chat, null, timedWake);
      return removed;
    });
  const end = (chat: AgentChatRef) =>
    gate.run(chat.workspaceId, Effect.asVoid(endLocked(chat, false)));

  /** Ends the snooze of a conversation before its time, unless an earlier change ended it. */
  const wakeEarly = (key: string) => {
    const snooze = snoozes.get(key);
    if (!snooze) return;
    background(
      snooze.chat.workspaceId,
      "A snoozed session could not wake.",
      gate.run(
        snooze.chat.workspaceId,
        Effect.suspend(() =>
          snoozes.get(key) === snooze ? Effect.asVoid(endLocked(snooze.chat, false)) : Effect.void,
        ),
      ),
    );
  };

  /**
   * Checks a watched workspace in the lane of the workspace. `saved` rereads the snoozed
   * conversations first, and `runner` also rereads the live sessions. The check then builds the
   * families, ends the snoozes that left the session list, and wakes the conversations that need
   * the user.
   */
  const checkWatch = (workspaceId: string, read: CheckRead) =>
    Effect.gen(function* () {
      const watch = watches.get(workspaceId);
      if (!watch) return;
      // The lane of the workspace runs every change of its snoozes, so the list stays the same.
      const chats = snoozesOf(workspaceId).map(({ chat }) => chat);
      if (read !== "families") {
        const data = yield* readSnoozedConversations(deps, workspaceId, chats);
        if (watches.get(workspaceId) !== watch) return;
        watch.setData(data);
      }
      if (read === "runner") {
        const runnerIds = yield* onlineCheckoutIds(deps.registry, workspaceId);
        yield* watch.readSessions(
          Effect.forEach(
            runnerIds,
            (runnerId) => {
              const scope = { runnerId, workspaceId };
              return observeOnlineRunner(deps.registry, scope, deps.live.attach(scope));
            },
            { concurrency: "unbounded" },
          ).pipe(
            Effect.map((snapshots) => ({
              sessions: snapshots.flatMap((snapshot) => snapshot?.sessions ?? []),
            })),
          ),
        );
        if (watches.get(workspaceId) !== watch) return;
      }
      const result = watch.rebuild(chats);
      if (!result) return;
      for (const chat of result.left) yield* endLocked(chat, false);
      for (const key of result.wake) wakeEarly(key);
      clearFailure(workspaceId, "watch");
    });
  /** Queues a check. A check that waits in the lane takes the request, with the later read. */
  const queueCheck = (workspaceId: string, read: CheckRead) => {
    if (!run || !watches.has(workspaceId)) return;
    const queued = queuedChecks.get(workspaceId);
    if (queued !== undefined) {
      if (CHECK_READS.indexOf(read) > CHECK_READS.indexOf(queued))
        queuedChecks.set(workspaceId, read);
      return;
    }
    queuedChecks.set(workspaceId, read);
    background(
      workspaceId,
      watchFailure,
      gate.run(
        workspaceId,
        Effect.suspend(() => {
          const next = queuedChecks.get(workspaceId) ?? read;
          queuedChecks.delete(workspaceId);
          return checkWatch(workspaceId, next);
        }),
      ),
    );
  };

  /** The active native session of a conversation, for the navigation of **Snooze ended**. */
  const activeSessionOf = (chat: AgentChatRef) =>
    readSnoozedConversations(deps, chat.workspaceId, [chat]).pipe(
      Effect.map((data) => snoozeFamilyOf(data, chat)?.active ?? null),
    );

  const timedWake = (snooze: SessionSnooze & { wakeAt: number }) => {
    const { wakeAt } = snooze;
    const { workspaceId } = snooze.chat;
    const key = handoffChatKey(snooze.chat);
    return Effect.gen(function* () {
      const removed = yield* gate.run(
        workspaceId,
        Effect.suspend(() =>
          snoozes.get(key) === snooze ? endLocked(snooze.chat, true) : Effect.succeed(null),
        ),
      );
      clearFailure(workspaceId, "wake");
      if (!removed || !open.has(workspaceId)) return;
      const active = yield* activeSessionOf(removed.chat).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            reportFailure(
              workspaceId,
              "wake",
              healthMessage("A snooze ended without its notification.", errorMessage(error)),
            );
            return null;
          }),
        ),
      );
      // A chat without a native session has nothing to open.
      if (active)
        deps.notifySnoozeEnded(workspaceId, {
          chat: removed.chat,
          wakeAt,
          session: {
            runnerId: active.runnerId,
            externalSessionId: active.externalSessionId,
            runtimeKind: active.runtimeKind,
            workingDirectory: active.workingDirectory,
          },
        });
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          reportFailure(
            workspaceId,
            "wake",
            healthMessage(
              "A snoozed session could not wake. OpenDucktor tries again in one minute.",
              errorMessage(error),
            ),
          );
        }),
      ),
    );
  };

  /** Ends each due snooze. Returns the time of the check. */
  const wakeDue = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    // A wake changes the index, so the loop reads a copy.
    const due = [...snoozes.values()].filter(
      (snooze): snooze is SessionSnooze & { wakeAt: number } =>
        snooze.wakeAt !== null && snooze.wakeAt <= now,
    );
    for (const snooze of due) yield* timedWake(snooze);
    return now;
  });

  const earliestWake = () => {
    let earliest: number | null = null;
    for (const { wakeAt } of snoozes.values())
      if (wakeAt !== null && (earliest === null || wakeAt < earliest)) earliest = wakeAt;
    return earliest;
  };

  /**
   * One timer for the earliest wake time. It compares wall-clock times and checks again at least
   * once a minute, so a system sleep or a clock change delays a wake by at most one minute.
   */
  const timer = Effect.gen(function* () {
    for (;;) {
      const checkedAt = yield* wakeDue;
      const change = timerChange;
      const next = earliestWake();
      if (next === null) {
        yield* Deferred.await(change);
        continue;
      }
      // A snooze that was due at the check is still here only when its wake failed.
      const now = yield* Clock.currentTimeMillis;
      const delay =
        next <= checkedAt
          ? CHECK_INTERVAL_MS
          : Math.min(Math.max(next - now, 0), CHECK_INTERVAL_MS);
      yield* Effect.raceFirst(Effect.sleep(delay), Deferred.await(change));
    }
  });

  return {
    /** Deletes the past-due snoozes without events, then starts the timer and the watches. */
    initialize: () =>
      Effect.gen(function* () {
        yield* store.removeDue(yield* Clock.currentTimeMillis);
        for (const snooze of yield* store.listAll())
          snoozes.set(handoffChatKey(snooze.chat), snooze);
        open = new Set(yield* deps.listOpenWorkspaceIds());
        const fibers = yield* Scope.provide(FiberSet.make<void, never>(), scope);
        const fork = yield* FiberSet.runtime(fibers)();
        run = (effect) => {
          if (!stopped) fork(effect.pipe(Effect.asVoid, Effect.ignore));
        };
        run(timer);
        syncWatches();
      }),
    set: (input: SessionSnoozeSet) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        if (input.wakeAt !== null && input.wakeAt <= now)
          return yield* new HostValidationError({
            field: "wakeAt",
            message: SESSION_SNOOZE_FUTURE_TIME_MESSAGE,
          });
        const chat = keyedChat(input.chat);
        const { workspaceId } = chat;
        const snooze: SessionSnooze = { chat, snoozedAt: now, wakeAt: input.wakeAt };
        yield* gate.run(
          workspaceId,
          Effect.gen(function* () {
            // The same rule that ends a snooze when its conversation leaves the session list.
            const data = yield* readSnoozedConversations(deps, workspaceId, [chat]);
            if (!snoozeFamilyOf(data, chat))
              return yield* new HostValidationError({
                field: "chat",
                message: "Only a session in the session list can snooze. Reload the session list.",
              });
            const checkouts = yield* checkoutCandidates(deps.registry, workspaceId);
            yield* store.set(snooze);
            snoozes.set(handoffChatKey(chat), snooze);
            for (const { runnerId } of checkouts) publishChange(runnerId, chat, snooze);
          }),
        );
        changeTimer();
        if (!open.has(workspaceId)) return;
        if (!watches.has(workspaceId)) watches.set(workspaceId, createSnoozeWatch());
        // A set that races with a question or an error wakes at the check after it.
        queueCheck(workspaceId, "runner");
      }),
    /** Ends a snooze. A conversation without a snooze stays unchanged. */
    wake: ({ chat }: SessionSnoozeWake) => end(chat),
    list: (scope: WorkspaceRef) => store.list(scope),
    isSnoozed: (chat: AgentChatRef): boolean => snoozes.has(handoffChatKey(chat)),
    /** Reads a live change of a watched workspace. It reads no saved data. */
    acceptLive(envelope: AgentSessionLiveEnvelope) {
      const workspaceId = liveEnvelopeWorkspaceId(envelope);
      if (workspaceId === null) return;
      const watch = watches.get(workspaceId);
      if (!watch) return;
      const { wake, recheck } = watch.applyLive(envelope);
      for (const key of wake) wakeEarly(key);
      if (recheck) queueCheck(workspaceId, "families");
    },
    /**
     * Ends the snooze of a conversation that the user sends a message to: the conversation itself,
     * or a session that its row shows, such as the active session of a side chat.
     */
    acceptUserMessage(target: { chat: AgentChatRef } | { session: AgentSessionLiveRef }) {
      if ("chat" in target) {
        wakeEarly(handoffChatKey(target.chat));
        return;
      }
      const key = agentSessionRefKey(target.session);
      for (const chatKey of watches.get(target.session.workspaceId)?.showing(key) ?? [])
        wakeEarly(chatKey);
    },
    /** Reads a task change. It ends the snoozes of tasks that closed, left, or lost the session. */
    acceptTask(event: ExternalTaskSyncEvent) {
      if (event.kind !== "tasks_updated" || event.eventId === lastTaskEventId) return;
      lastTaskEventId = event.eventId;
      const named = new Set([...event.taskIds, ...event.removedTaskIds]);
      const affected = snoozesOf(event.workspaceId).flatMap(({ chat }) =>
        chat.kind === "task_session" && named.has(chat.taskId) ? [chat] : [],
      );
      if (affected.length === 0) return;
      if (watches.has(event.workspaceId)) {
        queueCheck(event.workspaceId, "saved");
        return;
      }
      // A closed workspace has no families, but a removed task still ends its snoozes.
      for (const chat of affected)
        if (event.removedTaskIds.includes(chat.taskId))
          background(chat.workspaceId, watchFailure, end(chat));
    },
    /** Reads a saved chat change. An archive ends the snooze of the chat. */
    acceptWorkspaceSession(workspaceId: string, session: WorkspaceSession) {
      const chat: AgentChatRef = { workspaceId, kind: "workspace_session", sessionId: session.id };
      if (!snoozes.has(handoffChatKey(chat))) return;
      if (session.archivedAt !== null) {
        background(workspaceId, watchFailure, end(chat));
        return;
      }
      if (watches.get(workspaceId)?.updateChat(session)) queueCheck(workspaceId, "families");
    },
    /** Rereads the saved sessions after a runner left with its sessions. It ends their snoozes. */
    acceptRunnerRemoval() {
      for (const workspaceId of watches.keys()) queueCheck(workspaceId, "saved");
    },
    /** Watches the open workspaces only. A closed workspace still ends its snoozes at their wake time. */
    openWorkspacesChanged(workspaceIds: readonly string[]) {
      open = new Set(workspaceIds);
      if (run) syncWatches();
    },
    dispose: () =>
      Effect.suspend(() => {
        stopped = true;
        run = null;
        watches.clear();
        return Scope.close(scope, Exit.void);
      }),
  };
};
export type SessionSnoozeService = ReturnType<typeof createSessionSnoozeService>;
