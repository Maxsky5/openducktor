import { type GitConflictOperation } from "@openducktor/contracts";
import { type AgentPromptGitContext } from "../../task-workflow/task-prompts";
import { GIT_CONFLICT_INSTRUCTIONS } from "./prompt-templates";
import type { SpecPlanBuildPromptId } from "./ids";

/** The prompt of the Spec, Plan, Build workflow that a launch sends into a running session. */
export type AgentMessageTemplateId = "messages.build_git_conflict";
/** The prompts of the Spec, Plan, Build workflow that start a session. */
export type AgentKickoffTemplateId = Exclude<
  Extract<SpecPlanBuildPromptId, `messages.${string}`>,
  AgentMessageTemplateId
>;

export type GitConflictRequestContext = {
  operation: GitConflictOperation;
  workingDirectory: string;
  currentBranch: string | null;
  targetBranch: string | null;
  conflictedFiles: readonly string[];
  conflictOutput: string | null;
};

const unavailable = (value: string | null) => value?.trim() || "Unavailable";

/** The labelled conflict facts that a Git conflict message template renders. */
export const gitConflictPromptContext = (git: GitConflictRequestContext): AgentPromptGitContext => {
  return {
    operationLabel: GIT_CONFLICT_OPERATION_LABELS[git.operation],
    currentBranch: unavailable(git.currentBranch),
    targetBranch: unavailable(git.targetBranch),
    conflictedFiles: [...git.conflictedFiles],
    conflictOutput: unavailable(git.conflictOutput),
  };
};

/** Required facts stay outside custom task text so overrides cannot drop the target. */
export const buildGitConflictAssistancePrompt = (input: {
  git: GitConflictRequestContext;
  instructions?: string;
}): string => {
  const { git } = input;
  const { operationLabel } = gitConflictPromptContext(git);
  const instructions = input.instructions ?? GIT_CONFLICT_INSTRUCTIONS;
  return [
    instructions,
    [
      "Git conflict context",
      `- Operation: ${operationLabel}`,
      `- Working directory: ${git.workingDirectory}`,
      `- Current branch: ${unavailable(git.currentBranch)}`,
      `- Target branch: ${unavailable(git.targetBranch)}`,
      "- Conflicted files:",
      git.conflictedFiles.length
        ? git.conflictedFiles.map((path) => `  - ${path}`).join("\n")
        : "  Unavailable",
      "Git output:",
      unavailable(git.conflictOutput),
    ].join("\n"),
  ].join("\n\n");
};

const GIT_CONFLICT_OPERATION_LABELS = {
  rebase: "rebase",
  pull_rebase: "pull with rebase",
  direct_merge_merge_commit: "direct merge with a merge commit",
  direct_merge_squash: "direct squash merge",
  direct_merge_rebase: "direct merge with rebase",
} satisfies Record<GitConflictOperation, string>;
