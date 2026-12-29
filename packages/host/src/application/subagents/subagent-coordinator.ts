import type { RunOnRunner } from "../../ports/runner-registry-port";
import {
  type AgentChatRef,
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveRef,
  type SubagentResultResend,
  type SubagentStop,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { agentSessionRefKey, hasActiveSubagentDelivery } from "@openducktor/core";
import { Clock, Effect } from "effect";
import { handoffChatKey } from "../../domain/handoff-chat-key";
import { toHostOperationError, type HostError } from "../../effect/host-errors";
import type {
  AgentSessionTurnRecord,
  AgentSessionTurnStorePort,
  TurnRelation,
} from "../../ports/agent-session-turn-store-port";
import type { SideChatStorePort } from "../../ports/side-chat-store-port";
import type {
  AgentMessageDeliveryDependencies,
  AgentMessageDeliveryService,
} from "../agent-sessions/agent-message-delivery-service";
import type { SubagentMessageDelivery } from "../agent-sessions/subagent-message-delivery";
import type { AgentSessionLiveControlPort } from "../agent-sessions/agent-session-live-state-service";
import { hasQueuedMessages } from "../agent-sessions/queued-messages";
import type { SubagentTools, SubagentCaller } from "../mcp/odt-mcp-bridge-subagent-tools";
import { hasSessionWork } from "../agent-sessions/session-foreground-readiness";
import { withHistoryTurnReads } from "../runtimes/session-history-turn-reads";
import type { createModelDiscovery } from "./model-discovery";
import { createSubagentAnswers } from "./subagent-answers";
import { createSubagentDelivery } from "./subagent-delivery";
import { createSubagentEvents } from "./subagent-events";
import { createSubagentHistory } from "./subagent-history";
import { createSubagentLauncher, type SubagentLaunchDependencies } from "./subagent-launch";
import { conversation, createSubagentParents } from "./subagent-parent";
import {
  type Conversation,
  createSubagentRuns,
  invalidSubagent,
  isTerminal,
  latestRun,
  statusOf,
} from "./subagent-runs";
import { createSubagentRecovery } from "./subagent-recovery";
import { createSubagentRelease } from "./subagent-release";
import { createSubagentStop } from "./subagent-stop";
import type { SubagentWork } from "./subagent-work";

type Dependencies = Omit<
  SubagentLaunchDependencies,
  "runs" | "events" | "stopped" | "parents" | "restore" | "inspect"
> &
  Parameters<typeof createSubagentParents>[0] &
  Pick<Parameters<typeof createSubagentHistory>[0], "readHistory" | "owners"> &
  Pick<
    Parameters<typeof createSubagentRelease>[0],
    "runSessionOperation" | "releaseSession" | "reattachSession" | "log"
  > & {
    live: Pick<AgentSessionLiveControlPort, "hasScheduledAutoResume">;
    turns: Pick<
      AgentSessionTurnStorePort,
      "listTurns" | "listUnreportedSubagents" | "relateTurn" | "recordTurnEnd"
    >;
    store: SideChatStorePort;
    onRunner: RunOnRunner;
    awaitJournal: () => Effect.Effect<void, HostError>;
    persist: (write: Effect.Effect<void, HostError>) => void;
    messages: SubagentMessageDelivery & Pick<AgentMessageDeliveryService, "listQueues">;
    publish: AgentMessageDeliveryDependencies["publish"];
    observeWork: (work: SubagentWork) => void;
    discover: ReturnType<typeof createModelDiscovery>;
    reply: AgentSessionLiveControlPort["replyQuestion"];
    stopNative: AgentSessionLiveControlPort["stopSession"];
    revokeStaleWorkStarts: () => Effect.Effect<void, HostError>;
    now: () => string;
  };

export function createSubagentCoordinator(deps: Dependencies) {
  const { messages, live, newId, runBackground, store, digest } = deps;
  const parents = createSubagentParents(deps);
  const schedule = (parent: Conversation): void => delivery.schedule(parent);
  const runs = createSubagentRuns({
    // An open question keeps its ID after a server restart, so its parent can still answer it.
    questionId: (runId, { requestId, requestInstanceId }) =>
      digest(new TextEncoder().encode(JSON.stringify([runId, requestId, requestInstanceId]))).slice(
        0,
        32,
      ),
    now: deps.now,
    stopped: (ref): boolean => stop.stopped(ref),
    schedule,
    publish: deps.publish,
    observeWork: (work) => {
      deps.observeWork(work);
      if (work.subagent) release.check(runs.byRef(work.subagent));
    },
    releaseQueue: messages.releaseQueue,
  });
  // Checks coordinator work. The caller also checks live activity and queues in the family.
  const hasWork = (ref: AgentSessionLiveRef) => {
    if (runs.open(ref)) return true;
    const children = runs.descendants(ref);
    for (const session of children) {
      if (
        session.stopping ||
        session.launch ||
        session.stopUnowned ||
        session.runs.some(
          (run) =>
            !run.historical && (!isTerminal(run.view) || hasActiveSubagentDelivery(run.view)),
        )
      )
        return true;
    }
    return false;
  };
  const release = createSubagentRelease({
    ...deps,
    runs,
    hasWork,
    hasQueuedMessages: (ref) => hasQueuedMessages(messages.listQueues, ref),
  });
  const history = createSubagentHistory({ ...deps, runs, parents });
  const relate = (
    ref: AgentSessionLiveRef,
    userMessageId: string,
    relation: TurnRelation,
    end?: AgentSessionTurnRecord["end"],
  ) => {
    const { runtimeKind, externalSessionId, workspaceId } = ref;
    const turn = {
      runnerId: ref.runnerId,
      runtimeKind,
      externalSessionId,
      workspaceId,
      userMessageId,
    };
    deps.persist(
      Effect.gen(function* () {
        yield* deps.onRunner(ref.runnerId, deps.awaitJournal());
        if (end) yield* deps.turns.recordTurnEnd(turn, end);
        yield* deps.turns.relateTurn(turn, relation);
      }),
    );
  };
  const stop = createSubagentStop({
    runs,
    history,
    messages,
    live,
    stopNative: deps.stopNative,
    revokeStaleWorkStarts: deps.revokeStaleWorkStarts,
    cancelled: (ref, id, runId) => relate(ref, id, { runId, terminal: "cancelled" }),
    settled: release.check,
  });
  const events = createSubagentEvents({
    runs,
    newId,
    schedule,
    releaseQueue: messages.releaseQueue,
    relate,
    firstAccepted: (session, firstMessageId) =>
      deps.persist(
        store
          .accept({ id: session.id, workspaceId: session.parent.chat.workspaceId, firstMessageId })
          .pipe(
            Effect.asVoid,
            Effect.mapError((cause) => toHostOperationError(cause, "subagent.accept")),
          ),
      ),
  });
  const delivery = createSubagentDelivery({
    runs,
    events,
    messages,
    live,
    runBackground,
    onRunner: deps.onRunner,
    newId,
    stopped: stop.stopped,
    refreshReceipts: history.refreshReceipts,
    reopen: release.reopen,
  });
  const launcher = createSubagentLauncher({
    ...deps,
    parents,
    runs,
    events,
    restore: history.restore,
    inspect: history.get,
    stopped: stop.stopped,
  });
  const answers = createSubagentAnswers({ runs, history, live, reply: deps.reply });
  const recovery = createSubagentRecovery({
    runs,
    events,
    history,
    awaitJournal: deps.awaitJournal,
  });
  const direct = (
    caller: SubagentCaller,
    input: { subagentId: string; runId?: string | undefined },
  ) =>
    Effect.gen(function* () {
      const { parent } = yield* parents.identify(caller);
      const session = yield* history.get(caller.workspaceId, input.subagentId);
      if (!session || handoffChatKey(session.parent.chat) !== handoffChatKey(parent.chat))
        return yield* invalidSubagent(
          "Only the direct parent can inspect or control this subagent. Check the subagent ID.",
        );
      runs.setParent(session, parent);
      const run = runs.lookup(input);
      if (!run)
        return yield* invalidSubagent(
          "No run matches this ID. Omit runId to inspect the latest run.",
        );
      return run;
    });
  const tools: SubagentTools = {
    odt_list_subagent_models: (caller, input) =>
      Effect.gen(function* () {
        const {
          parent: { target },
          current,
        } = yield* parents.identify(caller);
        const favorite = current
          ? {
              runnerId: target.runnerId,
              runtimeKind: target.runtimeKind,
              runtimeProfileId: target.runtimeProfileId,
              providerId: current.providerId,
              modelId: current.modelId,
            }
          : null;
        return yield* deps.discover(target, favorite, input);
      }),
    odt_start_subagent: (caller, input) =>
      Effect.gen(function* () {
        const startedAt = yield* Clock.currentTimeMillis;
        const { parent } = yield* parents.identify(caller);
        return yield* launcher.start(parent, input, startedAt).pipe(withHistoryTurnReads);
      }),
    odt_get_subagent: (caller, input) =>
      Effect.gen(function* () {
        const run = yield* direct(caller, input);
        if (run.historical) yield* history.get(caller.workspaceId, input.subagentId, true);
        return statusOf(run);
      }).pipe(withHistoryTurnReads),
    odt_answer_subagent_question: (caller, input) =>
      direct(caller, input).pipe(Effect.flatMap((run) => answers.answer(run, input))),
    odt_stop_subagent: (caller, input) =>
      Effect.gen(function* () {
        const run = yield* direct(caller, input);
        yield* stop.stop({
          runnerId: run.session.parent.target.runnerId,
          workspaceId: caller.workspaceId,
          subagentId: input.subagentId,
        });
        return { stopped: true } as const;
      }).pipe(withHistoryTurnReads),
  };
  const shouldHold = (key: string, delivery: "new_turn" | "steer") => {
    const session = runs.byTargetKey(key);
    if (!session) return false;
    const run = latestRun(session);
    return (
      session.stopping ||
      run.view.status === "starting" ||
      run.view.status === "delivery_unknown" ||
      (!run.historical && !isTerminal(run.view) && (delivery === "new_turn" || !run.tracker))
    );
  };
  const queues: NonNullable<AgentMessageDeliveryDependencies["subagents"]> = {
    reopen: release.reopen,
    hold: (key) => shouldHold(key, "new_turn"),
    holdSteer: (key) => shouldHold(key, "steer"),
    queueChanged: (ref, paused) => {
      const run = runs.open(ref);
      if (run && Boolean(run.paused) !== paused) {
        run.paused = paused;
        runs.changed(run);
      }
      if (!paused) runs.scheduleParent(ref);
      release.check(runs.byRef(ref));
    },
  };
  const rebind = (chat: AgentChatRef, target: AgentSessionLiveRef) =>
    runs.rebind(conversation(chat, target.runnerId, target));
  return {
    prepareSubagent: (ref: AgentSessionLiveRef) => history.forRef(ref).pipe(Effect.asVoid),
    prepareHandoff: (
      chat: AgentChatRef,
      source: AgentSessionLiveRef,
      target: AgentSessionLiveRef,
    ) =>
      history.forRef(source).pipe(
        Effect.flatMap((session) =>
          session
            ? Effect.sync(() => {
                session.usedByUser = true;
                rebind(chat, target);
                stop.resumed(target);
              })
            : Effect.fail(invalidSubagent("The subagent owner changed. Reopen this session.")),
        ),
      ),
    rebind,
    tools,
    queues,
    stop: (input: SubagentStop) => stop.stop(input).pipe(withHistoryTurnReads),
    withDescendants: stop.withDescendants,
    withOwnerCleanup: stop.withOwnerCleanup,
    stopped: stop.stopped,
    onInputIssued: (ref: AgentSessionLiveRef, kind: "message" | "continuation") => {
      stop.resumed(ref);
      if (kind === "continuation") events.continued(ref);
    },
    ownsNotice: events.ownsNotice,
    replyQuestion: answers.replyQuestion,
    project: history.project,
    list: ({ workspaceId }: WorkspaceRef) =>
      history.list(workspaceId).pipe(Effect.map((rows) => rows.map((item) => item.link))),
    listRuns: runs.list,
    evict: (
      scope: (WorkspaceRef & { taskId?: string; roles?: readonly string[] }) | { runnerId: string },
    ) => {
      const keys = new Set<string>();
      const owns = ({ chat, target }: Conversation) => {
        if ("runnerId" in scope) return target.runnerId === scope.runnerId;
        if (chat.workspaceId !== scope.workspaceId) return false;
        return (
          !scope.taskId ||
          (chat.kind === "task_session" &&
            chat.taskId === scope.taskId &&
            (!scope.roles || scope.roles.includes(chat.role)))
        );
      };
      for (const session of runs.sessions.values()) {
        const { parent, child } = session;
        if (!owns(parent)) continue;
        keys.add(agentSessionRefKey(parent.target));
        if (child) keys.add(agentSessionRefKey(child.target));
        runs.remove(session);
        // The link publisher only knows about launches which created a saved session.
        if ("taskId" in scope && scope.taskId && !child)
          deps.publish({
            type: "subagent_link_changed",
            runnerId: parent.target.runnerId,
            workspaceId: scope.workspaceId,
            subagentId: session.id,
            link: null,
          });
      }
      events.forget(keys);
      stop.forget(keys);
    },
    observe: (changes: readonly AgentSessionLiveEnvelope[]) => {
      events.observe(changes);
      for (const change of changes) {
        if (change.type === "session_upsert" && !hasSessionWork(change.session))
          release.check(runs.byRef(change.session.ref));
        else if (change.type === "usage_limit_auto_resume_updated")
          release.check(runs.byRef(change.ref));
      }
    },
    awaitedTargets: runs.awaitedTargets,
    recover: recovery.recover,
    resend: (scope: SubagentResultResend) =>
      Effect.gen(function* () {
        // Delivery must see receipts that arrived while runtime history was loading.
        yield* history.get(scope.workspaceId, scope.subagentId, true).pipe(withHistoryTurnReads);
        yield* delivery.resend(scope);
      }),
    family: (ref: AgentSessionLiveRef) =>
      history
        .hydrate([ref])
        .pipe(
          Effect.map(() => [
            ref,
            ...[...runs.descendants(ref)].flatMap(({ child }) => (child ? [child.target] : [])),
          ]),
        ),
    hasWork,
    /** Only client commands call it. A follow-up of the parent does not. */
    acceptUserMessage: (ref: AgentSessionLiveRef) => {
      const session = runs.byRef(ref);
      if (session) session.usedByUser = true;
    },
    shutdown: () => launcher.shutdown().pipe(Effect.andThen(stop.shutdown())),
  };
}
export type SubagentCoordinator = ReturnType<typeof createSubagentCoordinator>;
