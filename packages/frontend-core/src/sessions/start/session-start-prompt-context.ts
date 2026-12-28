import { type GitTargetBranch, WORKFLOW_PROMPT_IDS } from "@openducktor/contracts";
import { type KickoffPromptContextKind, requirePullRequestTarget } from "@openducktor/workflows";
import { effectiveTaskTargetBranch } from "../../lib/target-branch";

export const FEEDBACK_MESSAGE_REQUIRED_ERROR = "Feedback message is required before sending.";

type SessionStartKickoffPromptContext = {
  humanFeedback?: string;
  targetBranch?: GitTargetBranch;
};

type ResolveSessionStartKickoffPromptContextInput = {
  context: KickoffPromptContextKind;
  message?: string | undefined;
  taskTargetBranch?: GitTargetBranch | undefined;
  repoDefaultTargetBranch: GitTargetBranch | null;
};

export const resolveSessionStartKickoffPromptContext = ({
  context,
  message,
  taskTargetBranch,
  repoDefaultTargetBranch,
}: ResolveSessionStartKickoffPromptContextInput): SessionStartKickoffPromptContext => {
  switch (context) {
    case "none":
      return {};
    case "human_feedback": {
      const humanFeedback = message?.trim();
      if (!humanFeedback) {
        throw new Error(FEEDBACK_MESSAGE_REQUIRED_ERROR);
      }
      return { humanFeedback };
    }
    case "pull_request": {
      const targetBranch = effectiveTaskTargetBranch(taskTargetBranch, repoDefaultTargetBranch);
      if (!targetBranch)
        throw new Error(
          "The workspace default target branch is not loaded. Open the workspace, then retry.",
        );
      requirePullRequestTarget(WORKFLOW_PROMPT_IDS.pullRequest, targetBranch);
      return { targetBranch };
    }
  }
};
