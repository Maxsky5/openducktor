import type { ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import { useCallback, useMemo } from "react";
import { sonnerFeedback } from "@/lib/sonner-feedback";
import type { HumanReviewFeedbackStartRequest } from "@openducktor/frontend-core/tasks/workflow/human-review-feedback-flow";
import type { HumanReviewFeedbackModalModel } from "@openducktor/frontend-core/tasks/workflow/human-review-feedback-types";
import { useHumanReviewFeedback } from "@openducktor/frontend-core/tasks/workflow/use-human-review-feedback";
import type { AgentSessionSummary } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";

type UseAgentStudioHumanReviewFeedbackFlowArgs = {
  taskId: string;
  workspaceId: string | null;
  sessionsForTask: AgentSessionSummary[];
  selectedTask: TaskCard | null;
  startSessionRequest: (
    request: HumanReviewFeedbackStartRequest,
  ) => Promise<AgentSessionIdentity | undefined>;
};

type UseAgentStudioHumanReviewFeedbackFlowResult = {
  humanReviewFeedbackModal: HumanReviewFeedbackModalModel | null;
  openHumanReviewFeedback: (launchActionId: string) => void;
};

/** The shared human feedback form for the selected task of Agent Studio. */
export function useAgentStudioHumanReviewFeedbackFlow({
  taskId,
  workspaceId,
  sessionsForTask,
  selectedTask,
  startSessionRequest,
}: UseAgentStudioHumanReviewFeedbackFlowArgs): UseAgentStudioHumanReviewFeedbackFlowResult {
  const tasks = useMemo(() => (selectedTask ? [selectedTask] : []), [selectedTask]);
  const scope = useMemo(() => (workspaceId ? { workspaceId } : null), [workspaceId]);
  const { modal: humanReviewFeedbackModal, open } = useHumanReviewFeedback({
    tasks,
    scope,
    feedback: sonnerFeedback,
    sessions: sessionsForTask,
    startSession: startSessionRequest,
  });

  const openHumanReviewFeedback = useCallback(
    (launchActionId: string): void => {
      if (taskId) open(taskId, { kind: "launch", launchActionId });
    },
    [open, taskId],
  );

  return { humanReviewFeedbackModal, openHumanReviewFeedback };
}
