import {
  agentChatRefSchema,
  SESSION_SNOOZE_FUTURE_TIME_MESSAGE,
  type AgentChatRef,
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveSnapshot,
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
import { handoffChatKey } from "../../domain/handoff-chat-key";
import { causeMessage, errorMessage, HostValidationError } from "../../effect/host-errors";
import { createSerialGate } from "../../effect/serial-gate";
import type { SessionSnoozeStorePort } from "../../ports/session-snooze-store-port";
import type { SettingsConfigError } from "../../ports/settings-config-port";
import type { AgentSessionLiveStateService } from "./agent-session-live-state-service.types";
import {
  isSnoozeError,
  pendingInputSessions,
  snoozeFamilyOf,
  snoozeNeedsAttention,
} from "./session-snooze-attention";
import {
  applySnoozeLiveChange,
  emptySnoozeWatch,
  liveWorkspaceOf,
  readSnoozedConversations,
  type SnoozeConversationReads,
  type SnoozeWatch,
} from "./session-snooze-watch";

/** The longest wait between two checks of the wake times. A system sleep delays a wake by at most this time. */
const CHECK_INTERVAL_MS = 60_000;

type SnoozeChanged = Extract<AgentSessionLiveEnvelope, { type: "session_snooze_changed" }>;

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
  /** The runner whose live sessions the service reads. */
  runnerId: string;
  listOpenWorkspaceIds: () => Effect.Effect<string[], SettingsConfigError>;
  publish: (envelope: SnoozeChanged) => void;
  /** Sends **Snooze ended**. A closed workspace sends nothing. */
  notifySnoozeEnded: (workspaceId: string, ended: SnoozeEnded) => void;
  /** Reports a failure of the snoozes of a workspace. `null` clears it. */
  reportHealth: (workspaceId: string, message: string | null) => void;
};

/** The conversation of a key, without the fields that the key does not keep. */
const keyedChat = (chat: AgentChatRef) =>
  agentChatRefSchema.parse(JSON.parse(handoffChatKey(chat)));

const healthMessage = (prefix: string, detail: string) => `${prefix} ${detail}`.slice(0, 1000);

/**
 * Owns the session snoozes: saves them, ends each one at its wake time, ends it early when its
 * conversation needs the user, and ends it when the conversation leaves the session list. It
 * changes no task, session record, transcript, queue, or runtime.
 */
export const createSessionSnoozeService = (deps: Dependencies) => {
  const { store, runnerId } = deps;
  /** Every snooze of the host by conversation key, also of closed workspaces. */
  const snoozes = new Map<string, SessionSnooze>();
  const watches = new Map<string, SnoozeWatch>();
  /** Workspaces whose timed wake failed, so a later success clears the report. */
  const failedWakes = new Set<string>();
  /** Snoozes that an early wake ends now, so later live changes do not end them again. */
  const waking = new Set<string>();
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
  const background = (workspaceId: string, prefix: string, effect: Effect.Effect<void, unknown>) =>
    run?.(
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.sync(() =>
                deps.reportHealth(workspaceId, healthMessage(prefix, causeMessage(cause))),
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
      if (!wanted.has(workspaceId) || !open.has(workspaceId)) watches.delete(workspaceId);
    for (const workspaceId of wanted)
      if (open.has(workspaceId) && !watches.has(workspaceId)) {
        watches.set(workspaceId, emptySnoozeWatch());
        background(workspaceId, watchFailure, gate.run(workspaceId, loadWatch(workspaceId, true)));
      }
  };
  const watchFailure = "Snoozed sessions do not wake early in this workspace. Reopen it.";

  const publishEnded = (chat: AgentChatRef, timedWake: boolean) => {
    const envelope: SnoozeChanged = {
      type: "session_snooze_changed",
      runnerId,
      workspaceId: chat.workspaceId,
      chat,
      snooze: null,
    };
    if (timedWake) envelope.timedWake = true;
    deps.publish(envelope);
  };

  /** Ends a snooze in the lane of its workspace. Returns the deleted snooze, or null. */
  const endLocked = (chat: AgentChatRef, timedWake: boolean) =>
    Effect.gen(function* () {
      const key = handoffChatKey(chat);
      const known = snoozes.get(key);
      const removed = yield* store.remove(chat);
      snoozes.delete(key);
      waking.delete(key);
      watches.get(chat.workspaceId)?.families.delete(key);
      syncWatches();
      // A task or chat delete can delete the row first. The clients still drop the snooze.
      const ended = removed ?? known;
      if (ended) publishEnded(ended.chat, timedWake);
      return removed;
    });
  const end = (chat: AgentChatRef) => gate.run(chat.workspaceId, endLocked(chat, false));

  /** Ends the snooze of a conversation that needs the user. */
  const wakeEarly = (key: string) => {
    const snooze = snoozes.get(key);
    if (!snooze || waking.has(key)) return;
    waking.add(key);
    background(
      snooze.chat.workspaceId,
      "A snoozed session that needs you could not wake.",
      gate
        .run(
          snooze.chat.workspaceId,
          Effect.suspend(() =>
            snoozes.get(key) === snooze
              ? Effect.asVoid(endLocked(snooze.chat, false))
              : Effect.void,
          ),
        )
        .pipe(Effect.ensuring(Effect.sync(() => waking.delete(key)))),
    );
  };

  /** Builds the families of the watched snoozes. Ends the snoozes that left the session list. */
  const refreshFamilies = (workspaceId: string, watch: SnoozeWatch) =>
    Effect.gen(function* () {
      if (!watch.data) return;
      watch.families.clear();
      const left: AgentChatRef[] = [];
      for (const snooze of snoozesOf(workspaceId)) {
        const family = snoozeFamilyOf(watch.data, snooze.chat);
        if (family) watch.families.set(handoffChatKey(snooze.chat), family);
        else left.push(snooze.chat);
      }
      for (const chat of left) yield* endLocked(chat, false);
    });

  /** Wakes the conversations that need the user. `pending`: the sessions to check for input. */
  const evaluate = (watch: SnoozeWatch, pending: readonly AgentSessionLiveSnapshot[]) => {
    for (const [key, family] of watch.families)
      if (snoozeNeedsAttention(family, watch.sessions, pending)) wakeEarly(key);
  };

  /** Reads the snoozed conversations, and the live sessions when `attach` is set, then checks them. */
  const loadWatch = (workspaceId: string, attach: boolean) =>
    Effect.gen(function* () {
      const watch = watches.get(workspaceId);
      if (!watch) return;
      const data = yield* readSnoozedConversations(
        deps,
        workspaceId,
        snoozesOf(workspaceId).map(({ chat }) => chat),
      );
      if (watches.get(workspaceId) !== watch) return;
      watch.data = data;
      if (attach) {
        const changed = new Set<string>();
        watch.changed = changed;
        const snapshot = yield* deps.live
          .attach({ runnerId, workspaceId })
          .pipe(Effect.ensuring(Effect.sync(() => (watch.changed = null))));
        if (watches.get(workspaceId) !== watch) return;
        // A live change during the read is newer than the read, also a removal.
        const current = watch.sessions;
        watch.sessions = new Map(
          snapshot.sessions.map((session) => [agentSessionRefKey(session.ref), session]),
        );
        for (const key of changed) {
          const session = current.get(key);
          if (session) watch.sessions.set(key, session);
          else watch.sessions.delete(key);
        }
      }
      yield* refreshFamilies(workspaceId, watch);
      evaluate(watch, pendingInputSessions(watch.sessions));
    });

  /** Rereads the families of a watched workspace in the background, then checks them. */
  const reloadFamilies = (workspaceId: string) => {
    if (!watches.has(workspaceId)) return;
    background(workspaceId, watchFailure, gate.run(workspaceId, loadWatch(workspaceId, false)));
  };

  /** Applies a change of the saved conversations that a live change carries. */
  const updateFamilies = (workspaceId: string, watch: SnoozeWatch) =>
    background(
      workspaceId,
      watchFailure,
      gate.run(
        workspaceId,
        Effect.suspend(() =>
          watches.get(workspaceId) === watch
            ? refreshFamilies(workspaceId, watch).pipe(
                Effect.andThen(
                  Effect.sync(() => evaluate(watch, pendingInputSessions(watch.sessions))),
                ),
              )
            : Effect.void,
        ),
      ),
    );

  /** The active native session of a conversation, for the navigation of **Snooze ended**. */
  const activeSessionOf = (chat: AgentChatRef) =>
    readSnoozedConversations(deps, chat.workspaceId, [chat]).pipe(
      Effect.map((data) => snoozeFamilyOf(data, chat)?.active ?? null),
    );

  const timedWake = (snooze: SessionSnooze, wakeAt: number) => {
    const { workspaceId } = snooze.chat;
    const key = handoffChatKey(snooze.chat);
    return Effect.gen(function* () {
      const removed = yield* gate.run(
        workspaceId,
        Effect.suspend(() =>
          snoozes.get(key) === snooze ? endLocked(snooze.chat, true) : Effect.succeed(null),
        ),
      );
      if (failedWakes.delete(workspaceId)) deps.reportHealth(workspaceId, null);
      if (!removed || !open.has(workspaceId)) return;
      const active = yield* activeSessionOf(removed.chat).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            deps.reportHealth(
              workspaceId,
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
          failedWakes.add(workspaceId);
          deps.reportHealth(
            workspaceId,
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
    for (const snooze of due) yield* timedWake(snooze, snooze.wakeAt);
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
            yield* store.set(snooze);
            snoozes.set(handoffChatKey(chat), snooze);
            deps.publish({ type: "session_snooze_changed", runnerId, workspaceId, chat, snooze });
          }),
        );
        changeTimer();
        if (!open.has(workspaceId)) return;
        if (!watches.has(workspaceId)) watches.set(workspaceId, emptySnoozeWatch());
        // A set that races with a question or an error wakes at once.
        yield* gate
          .run(workspaceId, loadWatch(workspaceId, true))
          .pipe(
            Effect.catch((error) =>
              Effect.sync(() =>
                deps.reportHealth(workspaceId, healthMessage(watchFailure, errorMessage(error))),
              ),
            ),
          );
      }),
    /** Ends a snooze. A conversation without a snooze stays unchanged. */
    wake: ({ chat }: SessionSnoozeWake) => end(chat).pipe(Effect.asVoid),
    list: (scope: WorkspaceRef) => store.list(scope),
    /** Reads a live change of a watched workspace. It reads no saved data. */
    acceptLive(envelope: AgentSessionLiveEnvelope) {
      const workspaceId = liveWorkspaceOf(envelope);
      const watch = workspaceId === null ? undefined : watches.get(workspaceId);
      if (!watch || workspaceId === null) return;
      const check = applySnoozeLiveChange(watch, envelope);
      if (check?.type === "attention") evaluate(watch, check.pending);
      else if (check?.type === "families") updateFamilies(workspaceId, watch);
      else if (check?.type === "error")
        for (const [key, family] of watch.families)
          if (isSnoozeError(family, envelope, watch.sessions)) wakeEarly(key);
    },
    /** Reads a task change. It ends the snoozes of tasks that closed, left, or lost the session. */
    acceptTask(event: ExternalTaskSyncEvent) {
      if (event.kind !== "tasks_updated") return;
      const named = new Set([...event.taskIds, ...event.removedTaskIds]);
      const affected = snoozesOf(event.workspaceId).filter(
        ({ chat }) => chat.kind === "task_session" && named.has(chat.taskId),
      );
      if (affected.length === 0) return;
      if (watches.has(event.workspaceId)) {
        reloadFamilies(event.workspaceId);
        return;
      }
      // A closed workspace has no families, but a removed task still ends its snoozes.
      for (const { chat } of affected)
        if (chat.kind === "task_session" && event.removedTaskIds.includes(chat.taskId))
          background(chat.workspaceId, watchFailure, end(chat).pipe(Effect.asVoid));
    },
    /** Reads a saved chat change. An archive ends the snooze of the chat. */
    acceptWorkspaceSession(workspaceId: string, session: WorkspaceSession) {
      const chat: AgentChatRef = { workspaceId, kind: "workspace_session", sessionId: session.id };
      if (!snoozes.has(handoffChatKey(chat))) return;
      if (session.archivedAt !== null) {
        background(workspaceId, watchFailure, end(chat).pipe(Effect.asVoid));
        return;
      }
      const watch = watches.get(workspaceId);
      if (!watch?.data) return;
      watch.data.chats.set(session.id, session);
      updateFamilies(workspaceId, watch);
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
