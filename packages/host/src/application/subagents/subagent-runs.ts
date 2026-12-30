import {
  type AgentChatRef,
  type AgentMessageTarget,
  type AgentSessionLiveEnvelope,
  type AgentSessionLiveRef,
  type AgentSessionLiveSnapshot,
  type AgentTranscriptModelSelection,
  type LiveSubagentRun,
  type RunnerWorkspaceRef,
  type SessionLaunchResult,
  type SubagentProblem,
  type SubagentRun,
  type SubagentRunKey,
  type SubagentStartReply,
  subagentToolRun,
  type SubagentStatus,
  formatSessionLink,
} from "@openducktor/contracts";
import { agentSessionRefKey } from "@openducktor/core";
import { Clock, Deferred, Effect, Option } from "effect";
import { handoffChatKey } from "../../domain/handoff-chat-key";
import { type HostError, HostValidationError } from "../../effect/host-errors";
import type { AdmittedLaunch } from "../agent-sessions/session-launch-types";
import { isInRunnerWorkspace } from "../agent-sessions/runner-workspace-scope";
import type { SessionSendTracker } from "../session-directory/session-send-tracker";
import {
  projectInputs,
  publicQuestions,
  updateQuestions,
  type QuestionOccurrence,
} from "./subagent-input";
import { type Outcome, launchReply, replyPreview, resultNotice } from "./subagent-results";
import { type SubagentWork, willReportToParent } from "./subagent-work";

export type Conversation = {
  chat: AgentChatRef;
  target: AgentMessageTarget & { runtimeProfileId: string };
};
export type Delegation = {
  clientRequestId: string;
  requestFingerprint: string;
  id: string;
  parent: Conversation;
  child?: Conversation;
  firstMessageId?: string;
  launch?: AdmittedLaunch<SessionLaunchResult> & { releaseOwnerWait: () => void };
  /** A failed stop before the session had a saved owner. Only an explicit Stop retries it. */
  stopUnowned?: () => Effect.Effect<void, HostError>;
  runs: Run[];
  stopping: boolean;
  stopped: boolean;
  /** The user continued this subagent, so its session stays attached like a chat. */
  usedByUser?: boolean;
};
type WaitOutcome = "completed" | "input" | "uncertain";
const UNCONFIRMED: ReadonlySet<NonNullable<SubagentRun["delivery"]>> = new Set([
  "sending",
  "inbox",
  "unknown",
]);
export type Run = {
  session: Delegation;
  view: SubagentRun;
  questions: Map<string, QuestionOccurrence>;
  waiter?: Deferred.Deferred<WaitOutcome>;
  outcome?: Outcome;
  held?: boolean;
  /** A child started in this run. Its result has to be read before the parent turn can settle. */
  dependencies: Set<Run>;
  /** A read input of the latest native turn. */
  lastMessageId?: string;
  continuedMessageId?: string;
  tracker?: SessionSendTracker;
  order?: number;
  inline?: "issued" | { endedTurn: string | undefined };
  /** The turn ended before input cleared or an inline tool result reached the stream. */
  pendingOutcome?: Outcome;
  historical?: boolean;
  /** Set on a run of an earlier server: what its parent already read of it. */
  received?: { result: boolean; questions: Set<string> };
  paused?: boolean;
};

export const invalidSubagent = (message: string): HostValidationError =>
  new HostValidationError({ field: "subagent", message });
export const isTerminal = (view: SubagentRun): boolean =>
  view.status === "succeeded" || view.status === "failed" || view.status === "cancelled";
export const latestRun = (session: Delegation): Run => session.runs.at(-1)!;

// A restored session can still receive live input. Its old turn must not restart.
export function runForInput(session: Delegation | undefined): Run | undefined {
  if (!session || session.stopped || session.stopping) return;
  const run = latestRun(session);
  return isTerminal(run.view) ? undefined : run;
}
export const statusOf = (run: Run): SubagentStatus => ({
  ...subagentToolRun(run.view),
  questions:
    run.historical || run.view.status === "unconfirmed" || run.session.stopping
      ? []
      : publicQuestions(run.questions),
});
const sessionLink = ({ chat, target }: Conversation): string =>
  formatSessionLink(
    chat.kind === "workspace_session"
      ? { kind: "workspace", workspaceId: chat.workspaceId, workspaceSessionId: chat.sessionId }
      : {
          kind: "task",
          workspaceId: chat.workspaceId,
          taskId: chat.taskId,
          role: chat.role,
          externalSessionId: target.externalSessionId,
        },
  );

export function createDelegation(
  id: string,
  parent: Conversation,
  {
    clientRequestId,
    requestFingerprint,
  }: Pick<Delegation, "clientRequestId" | "requestFingerprint">,
): Delegation {
  return {
    id,
    parent,
    clientRequestId,
    requestFingerprint,
    runs: [],
    stopping: false,
    stopped: false,
  };
}

export function runTarget(member: Conversation, selection: AgentTranscriptModelSelection) {
  const { runtimeKind, runtimeProfileId } = member.target;
  return { session: sessionLink(member), model: { ...selection, runtimeKind, runtimeProfileId } };
}

export function createRun(
  session: Delegation,
  initial: Omit<SubagentRun, "subagentId" | "waitingFor" | "pendingInput">,
): Run {
  return {
    session,
    view: { ...initial, subagentId: session.id, waitingFor: [], pendingInput: [] },
    dependencies: new Set(),
    questions: new Map(),
  };
}

function updateWaiting(run: Run): void {
  const view = run.view;
  if (isTerminal(view)) return;
  const waitingFor: SubagentRun["waitingFor"] = [];
  if (view.pendingInput.some((input) => input.kind === "question")) waitingFor.push("question");
  if (view.pendingInput.some((input) => input.kind === "approval")) waitingFor.push("approval");
  if (run.paused) waitingFor.push("paused");
  let hasActiveChildren = false;
  let awaitingResults = false;
  for (const child of run.dependencies) {
    if (!isTerminal(child.view)) hasActiveChildren = true;
    else if (child.view.delivery !== "delivered" && child.view.delivery !== "suppressed")
      awaitingResults = true;
  }
  if (hasActiveChildren) waitingFor.push("descendants");
  if (awaitingResults) waitingFor.push("result_delivery");

  if (view.status !== "active" && view.status !== "waiting") {
    run.view = { ...view, waitingFor };
    return;
  }
  const waiting =
    view.pendingInput.some((input) => input.blocking) ||
    run.paused ||
    (!run.tracker && waitingFor.length > 0);
  const questions = [...run.questions.values()];
  run.view = {
    ...view,
    waitingFor,
    status: waiting ? "waiting" : "active",
    problem: questions.find((item) => item.problem)?.problem,
    deliveryProblem: questions.find((item) => item.noticeProblem)?.noticeProblem,
  };
}

export function createSubagentRuns(deps: {
  publish: (event: AgentSessionLiveEnvelope) => void;
  observeWork: (work: SubagentWork) => void;
  questionId: (runId: string, request: QuestionOccurrence["request"]) => string;
  now: () => string;
  schedule: (parent: Conversation) => void;
  stopped: (ref: AgentSessionLiveRef) => boolean;
  releaseQueue: (ref: AgentSessionLiveRef) => void;
}) {
  const sessions = new Map<string, Delegation>();
  const byTarget = new Map<string, Delegation>();
  const children = new Map<string, Set<Delegation>>();
  const reservations = new Map<string, Delegation>();
  let order = 0;
  const byRef = (ref: AgentSessionLiveRef) => byTarget.get(agentSessionRefKey(ref));
  const childrenOf = (ref: AgentSessionLiveRef) => children.get(agentSessionRefKey(ref)) ?? [];
  const tree = (roots: Iterable<Delegation>) => {
    const all = new Set(roots);
    for (const entry of all) {
      if (!entry.child) continue;
      for (const child of childrenOf(entry.child.target)) all.add(child);
    }
    return all;
  };
  const descendants = (ref: AgentSessionLiveRef) => tree(childrenOf(ref));
  const unfinished = (ref: AgentSessionLiveRef) => {
    const session = byRef(ref);
    if (!session) return;
    const run = latestRun(session);
    return isTerminal(run.view) || run.historical ? undefined : run;
  };
  const open = (ref: AgentSessionLiveRef) => {
    const run = unfinished(ref);
    return run?.session.stopped ? undefined : run;
  };
  const liveView = (run: Run): LiveSubagentRun["run"] =>
    run.session.runs[0] === run
      ? { ...run.view, clientRequestId: run.session.clientRequestId }
      : run.view;
  /** A change can also decide if each ancestor still waits for a result. */
  const reportWork = (changed: Delegation, changedDelivery?: SubagentRun["delivery"]) => {
    let delivery = changedDelivery;
    for (let session: Delegation | undefined = changed; session;) {
      const parent = session.parent.target;
      let state: SubagentWork["state"] = "settled";
      if (deps.stopped(parent)) state = "stopped";
      else if ([...childrenOf(parent)].some(({ runs }) => runs.some(willReportToParent)))
        state = "working";
      deps.observeWork({ parent, subagent: session.child?.target, state, delivery });
      session = byRef(parent);
      delivery = session?.runs.at(-1)?.view.delivery;
    }
  };
  const publish = (run: Run) => {
    const { parent } = run.session;
    updateWaiting(run);
    deps.publish({
      type: "subagent_run_changed",
      runnerId: parent.target.runnerId,
      workspaceId: parent.chat.workspaceId,
      parent: parent.chat,
      run: liveView(run),
    });
    reportWork(run.session, run.view.delivery);
  };
  const changed = (run: Run) => {
    publish(run);
    const parent = open(run.session.parent.target);
    if (parent?.dependencies.has(run)) publish(parent);
  };
  const reservationKey = (chat: AgentChatRef, id: string) =>
    JSON.stringify([handoffChatKey(chat), id]);
  const removeFromParent = (session: Delegation) => {
    reservations.delete(reservationKey(session.parent.chat, session.clientRequestId));
    const key = agentSessionRefKey(session.parent.target);
    const related = children.get(key);
    related?.delete(session);
    if (!related?.size) children.delete(key);
  };
  const setParent = (session: Delegation, parent: Conversation) => {
    const key = agentSessionRefKey(parent.target);
    if (session.parent !== parent && agentSessionRefKey(session.parent.target) !== key)
      removeFromParent(session);
    reservations.set(reservationKey(parent.chat, session.clientRequestId), session);
    session.parent = parent;
    const related = children.get(key);
    if (related) related.add(session);
    else children.set(key, new Set([session]));
  };
  const setChild = (session: Delegation, child: Conversation) => {
    if (session.child) byTarget.delete(agentSessionRefKey(session.child.target));
    session.child = child;
    byTarget.set(agentSessionRefKey(child.target), session);
  };
  const register = (session: Delegation) => {
    sessions.set(session.id, session);
    setParent(session, session.parent);
    if (session.child) byTarget.set(agentSessionRefKey(session.child.target), session);
  };
  const remove = (session: Delegation) => {
    sessions.delete(session.id);
    if (session.child) byTarget.delete(agentSessionRefKey(session.child.target));
    removeFromParent(session);
    const caller = byRef(session.parent.target);
    if (caller)
      for (const run of caller.runs) {
        for (const removed of session.runs) run.dependencies.delete(removed);
      }
    reportWork(session);
  };
  /** The open run of the parent cannot end before it reads the result of this run. */
  const join = (run: Run) => {
    open(run.session.parent.target)?.dependencies.add(run);
    changed(run);
  };
  const begin = (run: Run, wait = false) => {
    if (wait) run.waiter = Deferred.makeUnsafe<WaitOutcome>();
    run.session.runs.push(run);
    join(run);
  };
  const link = (session: Delegation, child: Conversation) => {
    setChild(session, child);
    const run = latestRun(session);
    run.view = { ...run.view, session: sessionLink(child) };
    publish(run);
  };
  const notify = (run: Run, why: WaitOutcome) => {
    if (run.waiter) Deferred.doneUnsafe(run.waiter, Effect.succeed(why));
    else deps.schedule(run.session.parent);
  };
  const deliveryOf = (run: Run): NonNullable<SubagentRun["delivery"]> => {
    if (run.historical || deps.stopped(run.session.parent.target)) return "suppressed";
    return run.received?.result ? "delivered" : "pending";
  };
  const finish = (run: Run, outcome: Outcome) => {
    if (run.outcome) return;
    run.outcome = outcome;
    delete run.held;
    delete run.pendingOutcome;
    run.order = ++order;
    run.questions.clear();
    delete run.tracker;
    run.view = {
      ...run.view,
      endedAt: outcome.completedAt ?? deps.now(),
      status: outcome.status,
      pendingInput: [],
      waitingFor: [],
      delivery: deliveryOf(run),
      problem: outcome.status === "failed" ? outcome.problem : undefined,
      deliveryProblem: undefined,
      ...(outcome.status === "succeeded" &&
        outcome.reply && { preview: replyPreview(outcome.reply.text) }),
    };
    changed(run);
    if (run.session.child) deps.releaseQueue(run.session.child.target);
    notify(run, "completed");
  };
  const markDelivery = (
    run: Run,
    delivery: NonNullable<SubagentRun["delivery"]>,
    problem?: SubagentProblem,
  ) => {
    const { deliveryProblem: _, ...current } = run.view;
    run.view = { ...current, delivery, ...(problem && { deliveryProblem: problem }) };
    changed(run);
  };
  const wait = (
    run: Run,
    deadline: number,
  ): Effect.Effect<SubagentStartReply, HostValidationError> =>
    Effect.gen(function* () {
      const remaining = deadline - (yield* Clock.currentTimeMillis);
      const signal = yield* Deferred.await(run.waiter!).pipe(
        Effect.timeoutOption(Math.max(0, remaining)),
      );
      const returned = Option.getOrElse(signal, () => "timeout" as const);
      if (returned === "completed" && run.outcome && run.view.delivery === "pending") {
        const reply = yield* launchReply({
          returned,
          run: { ...subagentToolRun(run.view), delivery: "sending" },
          result: resultNotice(run.view, run.outcome),
        });
        run.inline = "issued";
        markDelivery(run, "sending");
        return reply;
      }
      const reply = yield* launchReply({
        returned: returned === "completed" ? "uncertain" : returned,
        run: statusOf(run),
      });
      if (reply.returned === "input" && reply.run.questions.length) {
        for (const question of run.questions.values()) question.notified = true;
      }
      return reply;
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          delete run.waiter;
          if (run.view.delivery === "pending" || run.questions.size)
            deps.schedule(run.session.parent);
        }),
      ),
    );
  const updateInputs = (run: Run, session: AgentSessionLiveSnapshot) => {
    if (run.outcome || run.session.stopping || session.statusUnavailableReason) return;
    const previous = run.view.pendingInput;
    const requests = updateQuestions(
      run.questions,
      session,
      (request) => deps.questionId(run.view.runId, request),
      run.received?.questions,
    );
    const changedRequest = [...requests.values()].some(
      ({ id, request }) => id !== run.questions.get(request.requestId)?.id,
    );
    run.questions = requests;
    const pendingInput = projectInputs(session, !run.historical);
    if (!changedRequest && JSON.stringify(previous) === JSON.stringify(pendingInput)) return;
    run.view = { ...run.view, pendingInput };
    changed(run);
    if (pendingInput.length && !run.historical) notify(run, "input");
  };
  return {
    sessions,
    byTargetKey: (key: string) => byTarget.get(key),
    byRef,
    childrenOf,
    scheduleParent: (ref: AgentSessionLiveRef) => {
      const first = children.get(agentSessionRefKey(ref))?.values().next().value;
      if (first) deps.schedule(first.parent);
    },
    setParent,
    setChild,
    rebind: (current: Conversation) => {
      const key = handoffChatKey(current.chat);
      for (const session of sessions.values()) {
        if (handoffChatKey(session.parent.chat) === key) setParent(session, current);
        if (session.child && handoffChatKey(session.child.chat) === key) setChild(session, current);
      }
    },
    tree,
    descendants,
    open,
    unfinished,
    publish,
    changed,
    register,
    remove,
    join,
    begin,
    link,
    finish,
    wait,
    updateInputs,
    markDelivery,
    /** Gives a saved result to the parent, which could not read it before the server stopped. */
    requeue: (run: Run) => {
      delete run.historical;
      run.order = ++order;
      markDelivery(run, "pending");
      deps.schedule(run.session.parent);
    },
    interruptWait: (run: Run) => notify(run, "uncertain"),
    receipt: (parent: AgentChatRef, id: string) => reservations.get(reservationKey(parent, id)),
    uncertain: (run: Run) => {
      if (run.view.status !== "starting") return;
      run.view = { ...run.view, status: "delivery_unknown" };
      changed(run);
      notify(run, "uncertain");
    },
    lookup: ({
      runId,
      subagentId,
    }: Pick<SubagentRunKey, "subagentId"> & { runId?: string | undefined }) => {
      const session = sessions.get(subagentId);
      return (
        session &&
        (runId ? session.runs.find((run) => run.view.runId === runId) : latestRun(session))
      );
    },
    /** The children that still run, and the parents that did not confirm a result. */
    awaitedTargets: (scope: RunnerWorkspaceRef): AgentMessageTarget[] =>
      [...sessions.values()].flatMap(({ parent, child, runs }) => {
        if (!isInRunnerWorkspace(parent.target, scope)) return [];
        const live = runs.filter((run) => !run.historical);
        const targets: AgentMessageTarget[] = [];
        if (child && live.some((run) => !isTerminal(run.view))) targets.push(child.target);
        if (live.some(({ view }) => view.delivery && UNCONFIRMED.has(view.delivery)))
          targets.push(parent.target);
        return targets;
      }),
    list: (scope: RunnerWorkspaceRef): LiveSubagentRun[] => {
      const results: LiveSubagentRun[] = [];
      for (const { parent, runs } of sessions.values()) {
        if (
          parent.target.runnerId !== scope.runnerId ||
          parent.chat.workspaceId !== scope.workspaceId
        )
          continue;
        for (const run of runs)
          if (!run.historical || run.view.pendingInput.length)
            results.push({ parent: parent.chat, run: liveView(run) });
      }
      return results;
    },
  };
}

export type SubagentRuns = ReturnType<typeof createSubagentRuns>;
