import type {
  AgentSessionLiveReplyQuestionInput,
  SubagentAnswerInput,
} from "@openducktor/contracts";
import { agentSessionRefKey, agentSessionRefsEqual } from "@openducktor/core";
import { Effect } from "effect";
import { createSerialGate } from "../../effect/serial-gate";
import type { AgentSessionLiveControlPort } from "../agent-sessions/agent-session-live-state-service";
import type { SubagentHistory } from "./subagent-history";
import { invalidAnswer } from "./subagent-input";
import { type Run, type SubagentRuns, invalidSubagent, runForInput } from "./subagent-runs";

const obsolete = () =>
  invalidSubagent(
    "This question is no longer waiting for an answer. Open the current request in the subagent.",
  );

export function createSubagentAnswers(deps: {
  runs: SubagentRuns;
  history: Pick<SubagentHistory, "forRef">;
  live: Pick<AgentSessionLiveControlPort, "read">;
  reply: AgentSessionLiveControlPort["replyQuestion"];
}) {
  const gate = createSerialGate();
  const answer = (
    input: AgentSessionLiveReplyQuestionInput,
    agent?: { run: Run; occurrence: string },
  ) =>
    gate.run(
      agentSessionRefKey(input),
      Effect.gen(function* () {
        const session = yield* deps.history.forRef(input);
        const { requestInstanceId, ...reply } = input;
        if (!session) return agent ? yield* obsolete() : yield* deps.reply(reply);
        const target = session.child?.target;
        if (!target || !agentSessionRefsEqual(target, input)) return yield* obsolete();
        const current = yield* deps.live.read(target);
        if (current.type !== "live" || current.session.statusUnavailableReason)
          return yield* obsolete();
        const run = runForInput(session);
        if (!run || (agent && (run.historical || agent.run !== run))) return yield* obsolete();
        deps.runs.updateInputs(run, current.session);
        const question = run.questions.get(input.requestId);
        if (
          !question ||
          question.answering ||
          (agent && question.id !== agent.occurrence) ||
          (requestInstanceId !== undefined &&
            requestInstanceId !== question.request.requestInstanceId)
        )
          return yield* obsolete();
        if (agent) {
          const invalid = invalidAnswer(question.request, input.answers);
          if (invalid) return yield* invalid;
        }
        // The native reply outlives a cancelled MCP call. Keep the claim until it settles.
        yield* Effect.uninterruptible(
          Effect.gen(function* () {
            question.answering = true;
            const result = yield* Effect.result(
              deps.reply({
                ...target,
                requestId: input.requestId,
                answers: input.answers,
                blocking: question.request.blocking !== false,
              }),
            );
            if (result._tag === "Failure") {
              question.answering = false;
              if (run.questions.get(input.requestId) === question && !session.stopping) {
                question.problem = {
                  reason: result.failure.message,
                  correction: "Open the current question and try again.",
                };
                deps.runs.publish(run);
              }
              return yield* result.failure;
            }
          }),
        );
      }),
    );
  return {
    replyQuestion: (input: AgentSessionLiveReplyQuestionInput) => answer(input),
    answer: (run: Run, input: SubagentAnswerInput) =>
      Effect.gen(function* () {
        const child = run.session.child;
        const request = [...run.questions.values()].find((item) => item.id === input.requestId);
        if (!child || !request) return yield* obsolete();
        yield* answer(
          { ...child.target, requestId: request.request.requestId, answers: input.answers },
          { run, occurrence: input.requestId },
        );
        return { answered: true } as const;
      }),
  };
}
