import { useMemo } from "react";
import type { RuntimeReadiness } from "../../lib/use-runtime-readiness";
import type { AgentChatTranscriptNoticeAction } from "../send/agent-chat.types";
import type { useRuntimeTranscriptSessionHistory } from "./use-runtime-transcript-session-history";

type RetryState = Pick<
  ReturnType<typeof useRuntimeTranscriptSessionHistory>,
  "retryHistory" | "isRetryingHistory" | "retrySkills" | "isRetryingSkills" | "skillSurfaceError"
>;

const useRetryAction = (
  retry: (() => void) | null,
  isRetrying: boolean,
): AgentChatTranscriptNoticeAction | null =>
  useMemo(
    () =>
      retry
        ? { label: "Retry", onAction: retry, disabled: isRetrying, isPending: isRetrying }
        : null,
    [isRetrying, retry],
  );

/** The actions of the notices of a read-only transcript, as `deriveAgentChatReadiness` takes them. */
export const useRuntimeTranscriptNoticeActions = (
  history: RetryState,
  { refreshChecks, isLoadingChecks }: Pick<RuntimeReadiness, "refreshChecks" | "isLoadingChecks">,
) => {
  const { skillSurfaceError } = history;
  const runtimeBlockedAction = useMemo(
    () => ({
      label: "Recheck",
      onAction: () => void refreshChecks(),
      disabled: isLoadingChecks,
      isPending: isLoadingChecks,
    }),
    [isLoadingChecks, refreshChecks],
  );
  const failedTranscriptAction = useRetryAction(history.retryHistory, history.isRetryingHistory);
  const retrySkillsAction = useRetryAction(history.retrySkills, history.isRetryingSkills);
  const catalogSurfaceFailure = useMemo(
    () =>
      skillSurfaceError === null ? null : { message: skillSurfaceError, action: retrySkillsAction },
    [retrySkillsAction, skillSurfaceError],
  );
  return { runtimeBlockedAction, failedTranscriptAction, catalogSurfaceFailure };
};
