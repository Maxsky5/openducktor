import type {
  AgentSessionLivePendingQuestionRequest as Question,
  AgentSessionLiveSnapshot,
  SubagentRun,
  SubagentProblem,
} from "@openducktor/contracts";
import { HostValidationError } from "../../effect/host-errors";

export type QuestionOccurrence = {
  id: string;
  request: Question;
  notified: boolean;
  answering: boolean;
  problem?: SubagentProblem;
  noticeProblem?: SubagentProblem;
};

export const parentCanAnswer = (request: Question) =>
  !request.unsupportedReason &&
  request.questions.length > 0 &&
  !request.questions.some((question) => question.secret);

export function updateQuestions(
  previous: Map<string, QuestionOccurrence>,
  session: AgentSessionLiveSnapshot,
  idOf: (request: Question) => string,
  notified?: ReadonlySet<string>,
) {
  const current = new Map<string, QuestionOccurrence>();
  for (const request of session.pendingQuestions) {
    const known = previous.get(request.requestId);
    if (known && request.requestInstanceId === known.request.requestInstanceId) {
      current.set(request.requestId, Object.assign(known, { request }));
      continue;
    }
    const id = idOf(request);
    const isNotified = notified?.has(id) === true;
    current.set(request.requestId, { id, request, notified: isNotified, answering: false });
  }
  return current;
}

export function projectInputs(
  session: AgentSessionLiveSnapshot,
  allowParentAnswers: boolean,
): SubagentRun["pendingInput"] {
  return [
    ...session.pendingQuestions.map((request) => ({
      kind: "question" as const,
      blocking: request.blocking !== false,
      parentCanAnswer: allowParentAnswers && parentCanAnswer(request),
    })),
    ...session.pendingApprovals.map(() => ({
      kind: "approval" as const,
      blocking: true,
      parentCanAnswer: false,
    })),
  ];
}

export function publicQuestions(occurrences: Map<string, QuestionOccurrence>): Question[] {
  const result: Question[] = [];
  for (const { request, id } of occurrences.values()) {
    if (!parentCanAnswer(request)) continue;
    const { requestInstanceId: _, ...question } = request;
    result.push({ ...question, requestId: id });
  }
  return result;
}

export function invalidAnswer(request: Question, answers: string[][]): HostValidationError | null {
  const invalid = (message: string) => new HostValidationError({ field: "answers", message });
  if (!parentCanAnswer(request)) return invalid("Only the user can answer this request.");
  if (answers.length !== request.questions.length)
    return invalid("Provide one answer group per question in order.");
  for (const [index, question] of request.questions.entries()) {
    const values = answers[index]!;
    if ((!values.length && question.required !== false) || values.some((value) => !value.trim()))
      return invalid(`Answer question ${index + 1} with a nonblank value.`);
    if (!question.multiple && values.length > 1)
      return invalid(`Choose only one answer for question ${index + 1}.`);
    if (new Set(values).size !== values.length) return invalid("Provide each choice only once.");
    if (
      question.options.length &&
      question.custom === false &&
      values.some(
        (value) => !question.options.some((option) => value === (option.value ?? option.label)),
      )
    )
      return invalid(`Select a listed option for question ${index + 1}.`);
  }
  return null;
}
