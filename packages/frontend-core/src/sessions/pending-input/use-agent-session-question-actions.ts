import type { AgentSessionScope } from "@openducktor/core";
import { useCallback, useMemo, useRef, useState } from "react";
import type { AgentQuestionRequest, AgentSessionIdentity } from "../../types/agent-orchestrator";
import type { AgentOperationsContextValue } from "../../types/session-slices";
import {
  type AgentSessionRequestState,
  removeAgentSessionRequestValue,
  selectPendingAgentSessionRequestValues,
  setAgentSessionRequestValue,
} from "./agent-session-request-state";
import { usePendingRequestTarget } from "./use-pending-request-target";

type UseAgentSessionQuestionActionsArgs = {
  sessionIdentity: AgentSessionIdentity | null;
  pendingQuestions: readonly AgentQuestionRequest[];
  canAnswerQuestions: boolean;
  answerAgentQuestion: AgentOperationsContextValue["answerAgentQuestion"];
  sessionScope?: AgentSessionScope | null | undefined;
};

export function useAgentSessionQuestionActions({
  sessionIdentity,
  pendingQuestions,
  canAnswerQuestions,
  answerAgentQuestion,
  sessionScope,
}: UseAgentSessionQuestionActionsArgs) {
  const [submittingQuestionBySessionKey, setSubmittingQuestionBySessionKey] = useState<
    AgentSessionRequestState<boolean>
  >({});
  const { session, sessionKey, requestIds, findRequest } = usePendingRequestTarget(
    sessionIdentity,
    pendingQuestions,
  );
  const submittingQuestionKeysRef = useRef(new Set<string>());

  const onSubmitQuestionAnswers = useCallback(
    async (requestId: string, answers: string[][]): Promise<void> => {
      if (!session || !sessionKey || !canAnswerQuestions) {
        return;
      }
      const request = findRequest(requestId);
      if (!request) {
        return;
      }
      const submitKey = `${sessionKey}\u0000${requestId}`;
      if (submittingQuestionKeysRef.current.has(submitKey)) {
        return;
      }
      submittingQuestionKeysRef.current.add(submitKey);

      setSubmittingQuestionBySessionKey((current) =>
        setAgentSessionRequestValue(current, sessionKey, requestId, true),
      );
      try {
        await answerAgentQuestion(session, request, answers, sessionScope ?? undefined);
      } finally {
        submittingQuestionKeysRef.current.delete(submitKey);
        setSubmittingQuestionBySessionKey((current) =>
          removeAgentSessionRequestValue(current, sessionKey, requestId),
        );
      }
    },
    [answerAgentQuestion, canAnswerQuestions, findRequest, session, sessionKey, sessionScope],
  );

  const isSubmittingQuestionByRequestId = useMemo(() => {
    if (!sessionKey) {
      return {};
    }

    return selectPendingAgentSessionRequestValues(
      submittingQuestionBySessionKey,
      sessionKey,
      requestIds,
    );
  }, [requestIds, sessionKey, submittingQuestionBySessionKey]);

  return {
    isSubmittingQuestionByRequestId,
    onSubmitQuestionAnswers,
  } satisfies {
    isSubmittingQuestionByRequestId: Record<string, boolean>;
    onSubmitQuestionAnswers: (requestId: string, answers: string[][]) => Promise<void>;
  };
}
