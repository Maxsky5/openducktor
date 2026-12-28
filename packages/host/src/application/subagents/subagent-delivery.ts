import type { RunOnRunner } from "../../ports/runner-registry-port";
import {
  SUBAGENT_RESEND_WARNING,
  type AcceptedAgentInput,
  type AcceptedAgentUserMessage,
  type AgentSessionLiveRef,
  type SubagentProblem,
  type SubagentRunKey,
  SESSION_MESSAGE_MAX_LENGTH,
} from "@openducktor/contracts";
import { agentSessionRefKey, canResendSubagentResult } from "@openducktor/core";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import { AgentSessionMessageAcceptedError } from "../../ports/agent-session-send-error";
import type { AgentMessageDeliveryDependencies } from "../agent-sessions/agent-message-delivery-service";
import type { SubagentMessageDelivery } from "../agent-sessions/subagent-message-delivery";
import type { SendOutcome } from "../agent-sessions/agent-message-send-outcome";
import type { AgentSessionLiveControlPort } from "../agent-sessions/agent-session-live-state-service";
import {
  hasBlockingInput,
  hasForegroundTurn,
  isReadyForTurn,
} from "../agent-sessions/session-foreground-readiness";
import type { Notice, SubagentEvents } from "./subagent-events";
import type { SubagentHistory } from "./subagent-history";
import { parentCanAnswer, type QuestionOccurrence } from "./subagent-input";
import { type Outcome, questionNotice, resultBatch } from "./subagent-results";
import {
  type Conversation,
  type Run,
  type SubagentRuns,
  invalidSubagent,
  latestRun,
} from "./subagent-runs";

type ResultRun = Run & { outcome: Outcome };
type QuestionNotice = { run: Run; question: QuestionOccurrence };

const resendUnavailable = () =>
  invalidSubagent("Only a failed or uncertain result can be resent. Reload the run.");
const pendingResult = (run: Run): run is ResultRun =>
  !run.waiter && !!run.outcome && run.view.delivery === "pending";

function isStaleQuestion({ run, question }: QuestionNotice): boolean {
  return (
    run.session.stopping ||
    question.answering ||
    !parentCanAnswer(question.request) ||
    run.questions.get(question.request.requestId) !== question
  );
}

function noticeReceipt(outcome: SendOutcome): AcceptedAgentUserMessage | undefined {
  let receipt: AcceptedAgentInput | undefined;
  if (outcome.kind === "accepted") {
    receipt = outcome.acceptedMessage;
  } else if (
    outcome.kind === "accepted_then_failed" &&
    outcome.error instanceof AgentSessionMessageAcceptedError
  ) {
    receipt = outcome.error.failure.acceptedMessage;
  }
  return receipt?.type === "user_message" ? receipt : undefined;
}

/** The server delivers notices only on a live eligibility change. No timer reissues a send. */
export function createSubagentDelivery(deps: {
  runs: SubagentRuns;
  events: SubagentEvents;
  refreshReceipts: SubagentHistory["refreshReceipts"];
  messages: SubagentMessageDelivery;
  live: Pick<AgentSessionLiveControlPort, "read">;
  onRunner: RunOnRunner;
  runBackground: AgentMessageDeliveryDependencies["runInBackground"];
  newId: () => string;
  stopped: (ref: AgentSessionLiveRef) => boolean;
  /** A released subagent can still get the result of its own subagent. */
  reopen: (ref: AgentSessionLiveRef) => Effect.Effect<void, HostError>;
}) {
  const { runs, messages, events } = deps;
  const resends = new WeakSet<Run>();
  const draining = new Set<string>();
  const changed = new Set<string>();
  const blocked = (target: AgentSessionLiveRef) =>
    deps.stopped(target) || messages.noticePaused(target);
  const setNoticeProblem = ({ run, question }: QuestionNotice, problem?: SubagentProblem) => {
    if (problem) question.noticeProblem = problem;
    else if (question.noticeProblem) delete question.noticeProblem;
    else return;
    runs.publish(run);
  };
  const pending = (parent: Conversation) => {
    const results: ResultRun[] = [];
    const questions: QuestionNotice[] = [];
    for (const session of runs.childrenOf(parent.target)) {
      for (const run of session.runs) {
        if (pendingResult(run)) results.push(run);
      }
      const run = latestRun(session);
      if (
        run.waiter ||
        run.historical ||
        run.outcome ||
        session.stopping ||
        session.stopped ||
        run.view.status === "unconfirmed"
      )
        continue;
      for (const question of run.questions.values()) {
        if (parentCanAnswer(question.request) && !question.notified && !question.answering)
          questions.push({ run, question });
      }
    }
    results.sort((a, b) => {
      if (!!a.historical !== !!b.historical) return a.historical ? -1 : 1;
      return a.order! - b.order! || a.view.runId.localeCompare(b.view.runId);
    });
    return { results, questions };
  };
  const readyDelivery = (target: AgentSessionLiveRef, canSteer: boolean) =>
    Effect.gen(function* () {
      yield* deps.reopen(target);
      const current = yield* deps.live.read(target);
      if (current.type !== "live")
        return yield* invalidSubagent("The parent session is not attached.");
      if (current.session.statusUnavailableReason)
        return yield* invalidSubagent(current.session.statusUnavailableReason);
      if (hasBlockingInput(current.session)) return;
      if (isReadyForTurn(current.session)) return "new_turn" as const;
      if (
        canSteer &&
        hasForegroundTurn(current.session) &&
        (yield* messages.canSteerNotice(target))
      )
        return "steer" as const;
    });
  const drain = (parent: Conversation): Effect.Effect<void, HostError> =>
    Effect.gen(function* () {
      const { target } = parent;
      if (blocked(target)) return;
      const available = pending(parent);
      if (!available.results.length && !available.questions.length) return;
      // The running turn can still have to read a notice of an earlier server.
      const recovered = [...available.results, ...available.questions.map(({ run }) => run)].some(
        ({ received }) => received,
      );
      const ready = yield* Effect.result(
        readyDelivery(target, !recovered).pipe(
          Effect.tap((mode) =>
            mode && available.results.some((item) => resends.has(item))
              ? deps.refreshReceipts(parent.chat)
              : Effect.void,
          ),
        ),
      );
      if (blocked(target)) return;
      const { results, questions } = pending(parent);
      if (ready._tag === "Failure") {
        const problem = {
          reason: ready.failure.message,
          correction:
            "Reopen the parent session. Delivery waits for a live session that can accept input.",
        };
        for (const run of results) runs.markDelivery(run, "pending", problem);
        for (const question of questions) setNoticeProblem(question, problem);
        return;
      }
      const delivery = ready.success;
      if (!delivery) return;
      const pendingQuestion = results.length ? undefined : questions[0];
      const { results: members, text: resultsText } = resultBatch(results);
      if (!members.length && !pendingQuestion) return;
      const text = pendingQuestion
        ? questionNotice(pendingQuestion.run.view, pendingQuestion.question.id)
        : resultsText;
      const morePending =
        results.length > members.length || questions.length > (pendingQuestion ? 1 : 0);
      if (text.length > SESSION_MESSAGE_MAX_LENGTH) {
        const problem = {
          reason: "The subagent reference exceeds the message limit.",
          correction: "Open the subagent and check its messages.",
        };
        for (const run of members) runs.markDelivery(run, "failed", problem);
        if (pendingQuestion) {
          pendingQuestion.question.notified = true;
          setNoticeProblem(pendingQuestion, problem);
        }
        if (morePending) schedule(parent);
        return;
      }
      const notice: Notice = {
        parent,
        submissionId: deps.newId(),
        results: members,
        issued: false,
      };
      events.sending(notice);
      for (const run of members) runs.markDelivery(run, "sending");
      if (pendingQuestion) {
        pendingQuestion.question.notified = true;
        setNoticeProblem(pendingQuestion);
      }
      const stale = () =>
        blocked(target) ||
        members.some((member) => member.view.delivery !== "sending") ||
        (pendingQuestion !== undefined && isStaleQuestion(pendingQuestion));
      const reportFailure = (uncertain: boolean, reason: string) => {
        if (!uncertain) events.refused(notice);
        const problem = {
          reason,
          correction: SUBAGENT_RESEND_WARNING,
        };
        for (const run of members) {
          if (run.view.delivery === "sending")
            runs.markDelivery(run, uncertain ? "unknown" : "failed", problem);
        }
        if (pendingQuestion) {
          setNoticeProblem(pendingQuestion, {
            reason,
            correction: "Open the subagent and answer its pending question.",
          });
        }
      };
      const send = () =>
        messages.sendNotice(
          {
            ...target,
            delivery,
            submissionId: notice.submissionId,
            parts: [{ kind: "text", text }],
            resolvedQuestionRequestIds: [],
          },
          {
            assertCurrent: () => {
              if (stale())
                throw invalidSubagent("The parent paused or this notice is no longer current.");
            },
            onSent: () => {
              notice.issued = true;
              for (const run of members) delete run.inline;
            },
          },
        );
      const outcome = yield* Effect.suspend(send).pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            if (!events.sent(notice, undefined))
              reportFailure(
                notice.issued,
                notice.issued
                  ? "Delivery was interrupted before the parent confirmed receipt."
                  : "Delivery was interrupted before the notice was sent.",
              );
          }),
        ),
      );
      if (events.sent(notice, noticeReceipt(outcome))) {
        if (morePending) schedule(parent);
        return;
      }
      if (!notice.issued && (outcome.kind === "busy" || stale())) {
        events.refused(notice);
        for (const run of members) {
          if (run.view.delivery === "sending") runs.markDelivery(run, "pending");
        }
        if (pendingQuestion) pendingQuestion.question.notified = false;
        // A late receipt can remove one member while its siblings are still pending.
        if (
          (pendingQuestion && morePending && stale()) ||
          members.some(({ view }) => view.delivery === "delivered" || view.delivery === "inbox")
        )
          schedule(parent);
        return;
      }
      const uncertain = outcome.kind === "unknown" || (notice.issued && outcome.kind !== "refused");
      reportFailure(
        uncertain,
        "error" in outcome ? outcome.error.message : "No read receipt was available.",
      );
      if (morePending) schedule(parent);
    });
  const schedule = (parent: Conversation): void => {
    const key = agentSessionRefKey(parent.target);
    if (deps.stopped(parent.target)) return;
    if (draining.has(key)) {
      changed.add(key);
      return;
    }
    draining.add(key);
    deps.runBackground(
      Effect.yieldNow.pipe(
        Effect.andThen(() => deps.onRunner(parent.target.runnerId, drain(parent))),
        Effect.ensuring(
          Effect.sync(() => {
            draining.delete(key);
            if (changed.delete(key)) schedule(parent);
          }),
        ),
      ),
    );
  };
  return {
    schedule,
    resend: (scope: SubagentRunKey & { workspaceId: string; runnerId: string }) =>
      Effect.gen(function* () {
        const run = runs.lookup(scope);
        if (
          !run ||
          run.session.parent.chat.workspaceId !== scope.workspaceId ||
          run.session.parent.target.runnerId !== scope.runnerId ||
          !canResendSubagentResult(run.view)
        )
          return yield* resendUnavailable();
        if (!run.outcome)
          return yield* invalidSubagent(
            "The runtime history does not confirm the result. Inspect the subagent and summarize the available messages for the parent.",
          );
        yield* deps.refreshReceipts(run.session.parent.chat);
        if (!canResendSubagentResult(run.view) || runs.lookup(scope) !== run)
          return yield* resendUnavailable();
        if (deps.stopped(run.session.parent.target))
          return yield* invalidSubagent(
            "The parent is stopped. Resume it before requesting a resend.",
          );
        resends.add(run);
        runs.markDelivery(run, "pending");
        schedule(run.session.parent);
      }),
  };
}
