import {
  RUNNER_COMMAND_INPUT_SCHEMAS,
  gitChangeSelectionRequestSchema,
  gitCommitStagedRequestSchema,
  gitCurrentBranchSchema,
  gitFetchRemoteRequestSchema,
  gitHistoryPageRequestSchema,
  gitLocalChangesRequestSchema,
  gitFilePatchRequestSchema,
  gitReadContextSchema,
  gitConflictOperationSchema,
  gitDiffScopeSchema,
  gitTargetBranchSchema,
} from "@openducktor/contracts";
import type {
  GitAbortConflictInput,
  GitAheadBehindInput,
  GitCommitAllInput,
  GitComparisonTargetInput,
  GitCreateWorktreeInput,
  GitDiffInput,
  GitPathInput,
  GitPushBranchInput,
  GitRebaseBranchInput,
  GitRemoveWorktreeInput,
  GitScopeInput,
  GitSwitchBranchInput,
  GitWorktreeStatusInput,
} from "../../application/git/git-service-inputs";
import { HostValidationError } from "../../effect/host-errors";
import {
  commandInputOptionalBooleanSchema,
  commandInputOptionalStringSchema,
  commandInputRecordSchema,
  commandInputStringSchema,
  type CommandInputRecord,
  type HostCommandArgs,
  optionalBoolean,
  optionalString,
  parseCommandInput,
  requireRecord,
  requireString,
} from "./command-inputs";

/** A folder of the runner, which has no workspace yet. */
export const parseGitCancelCloneInput = (input: HostCommandArgs) =>
  parseCommandInput(RUNNER_COMMAND_INPUT_SCHEMAS.git_cancel_clone, input, "git_cancel_clone");

export const parseGitPathInput = (input: HostCommandArgs): GitPathInput => {
  const record = requireRecord(commandInputRecordSchema.safeParse(input), "Git path input");
  return {
    repoPath: requireString(commandInputStringSchema.safeParse(record.repoPath), "repoPath"),
  };
};

export const parseGitScopeInput = (input: HostCommandArgs): GitScopeInput => {
  const record = requireRecord(commandInputRecordSchema.safeParse(input), "Git command input");
  const workspaceId = requireString(
    commandInputStringSchema.safeParse(record.workspaceId),
    "workspaceId",
  );
  const workingDir = optionalString(
    commandInputOptionalStringSchema.safeParse(record.workingDir),
    "workingDir",
  );

  const scope: GitScopeInput = workingDir ? { workspaceId, workingDir } : { workspaceId };
  const readContext = optionalReadContext(record);
  if (readContext) scope.readContext = readContext;
  return scope;
};

export const parseGitComparisonTargetInput = (input: HostCommandArgs): GitComparisonTargetInput => {
  const record = requireRecord(
    commandInputRecordSchema.safeParse(input),
    "Git comparison target input",
  );
  const scope = parseGitScopeInput(input);
  const parsed = gitTargetBranchSchema.safeParse(record.target);
  if (!parsed.success)
    throw new HostValidationError({ message: "Invalid Git comparison target.", field: "target" });
  return { ...scope, target: parsed.data };
};

export const parseGitAheadBehindInput = (input: HostCommandArgs): GitAheadBehindInput => {
  const record = requireRecord(commandInputRecordSchema.safeParse(input), "Git ahead/behind input");
  const workspaceId = requireString(
    commandInputStringSchema.safeParse(record.workspaceId),
    "workspaceId",
  );
  const targetBranch = requireString(
    commandInputStringSchema.safeParse(record.targetBranch),
    "targetBranch",
  );
  const workingDir = optionalString(
    commandInputOptionalStringSchema.safeParse(record.workingDir),
    "workingDir",
  );

  return workingDir ? { workspaceId, targetBranch, workingDir } : { workspaceId, targetBranch };
};

export const parseGitSwitchBranchInput = (input: HostCommandArgs): GitSwitchBranchInput => {
  const record = requireRecord(
    commandInputRecordSchema.safeParse(input),
    "Git switch branch input",
  );
  return {
    workspaceId: requireString(
      commandInputStringSchema.safeParse(record.workspaceId),
      "workspaceId",
    ),
    branch: requireString(commandInputStringSchema.safeParse(record.branch), "branch"),
    create:
      optionalBoolean(commandInputOptionalBooleanSchema.safeParse(record.create), "create") ??
      false,
  };
};

export const parseGitCreateWorktreeInput = (input: HostCommandArgs): GitCreateWorktreeInput => {
  const record = requireRecord(
    commandInputRecordSchema.safeParse(input),
    "Git create worktree input",
  );
  return {
    workspaceId: requireString(
      commandInputStringSchema.safeParse(record.workspaceId),
      "workspaceId",
    ),
    worktreePath: requireString(
      commandInputStringSchema.safeParse(record.worktreePath),
      "worktreePath",
    ),
    branch: requireString(commandInputStringSchema.safeParse(record.branch), "branch"),
    createBranch:
      optionalBoolean(
        commandInputOptionalBooleanSchema.safeParse(record.createBranch),
        "createBranch",
      ) ?? false,
  };
};

export const parseGitRemoveWorktreeInput = (input: HostCommandArgs): GitRemoveWorktreeInput => {
  const record = requireRecord(
    commandInputRecordSchema.safeParse(input),
    "Git remove worktree input",
  );
  return {
    workspaceId: requireString(
      commandInputStringSchema.safeParse(record.workspaceId),
      "workspaceId",
    ),
    worktreePath: requireString(
      commandInputStringSchema.safeParse(record.worktreePath),
      "worktreePath",
    ),
    force:
      optionalBoolean(commandInputOptionalBooleanSchema.safeParse(record.force), "force") ?? false,
  };
};

export const parseGitCommitAllInput = (input: HostCommandArgs): GitCommitAllInput => {
  const record = requireRecord(commandInputRecordSchema.safeParse(input), "Git commit input");
  const workspaceId = requireString(
    commandInputStringSchema.safeParse(record.workspaceId),
    "workspaceId",
  );
  const message = requireString(commandInputStringSchema.safeParse(record.message), "message");
  const workingDir = optionalString(
    commandInputOptionalStringSchema.safeParse(record.workingDir),
    "workingDir",
  );

  const result: GitCommitAllInput = workingDir
    ? { workspaceId, message, workingDir }
    : { workspaceId, message };
  if (record.expectedBranch !== undefined && record.expectedBranch !== null) {
    const parsed = gitCurrentBranchSchema.safeParse(record.expectedBranch);
    if (!parsed.success)
      throw new HostValidationError({ field: "expectedBranch", message: parsed.error.message });
    result.expectedBranch = parsed.data;
  }
  return result;
};

export const parseGitFilePatchInput = (input: HostCommandArgs) =>
  parseCommandInput(gitFilePatchRequestSchema, input, "git_get_file_patch");
export const parseGitLocalChangesInput = (input: HostCommandArgs) =>
  parseCommandInput(gitLocalChangesRequestSchema, input, "git_get_local_changes");

export const parseGitChangeSelectionInput = (input: HostCommandArgs) =>
  parseCommandInput(gitChangeSelectionRequestSchema, input, "git_change_selection");

export const parseGitCommitStagedInput = (input: HostCommandArgs) =>
  parseCommandInput(gitCommitStagedRequestSchema, input, "git_commit_staged");

export const parseGitHistoryPageInput = (input: HostCommandArgs) =>
  parseCommandInput(gitHistoryPageRequestSchema, input, "git_get_history_page");

export const parseGitFetchRemoteInput = (input: HostCommandArgs) =>
  parseCommandInput(gitFetchRemoteRequestSchema, input, "git_fetch_remote");

export const parseGitPushBranchInput = (input: HostCommandArgs): GitPushBranchInput => {
  const record = requireRecord(commandInputRecordSchema.safeParse(input), "Git push input");
  const workspaceId = requireString(
    commandInputStringSchema.safeParse(record.workspaceId),
    "workspaceId",
  );
  const branch = requireString(commandInputStringSchema.safeParse(record.branch), "branch");
  const remote =
    optionalString(commandInputOptionalStringSchema.safeParse(record.remote), "remote") ?? "origin";
  const workingDir = optionalString(
    commandInputOptionalStringSchema.safeParse(record.workingDir),
    "workingDir",
  );
  const setUpstream = optionalBoolean(
    commandInputOptionalBooleanSchema.safeParse(record.setUpstream),
    "setUpstream",
  );
  const forceWithLease = optionalBoolean(
    commandInputOptionalBooleanSchema.safeParse(record.forceWithLease),
    "forceWithLease",
  );

  const result: GitPushBranchInput = {
    workspaceId,
    branch,
    remote,
  };
  if (workingDir) {
    result.workingDir = workingDir;
  }
  if (setUpstream !== undefined) {
    result.setUpstream = setUpstream;
  }
  if (forceWithLease !== undefined) {
    result.forceWithLease = forceWithLease;
  }
  return result;
};

export const parseGitRebaseBranchInput = (input: HostCommandArgs): GitRebaseBranchInput => {
  const record = requireRecord(commandInputRecordSchema.safeParse(input), "Git rebase input");
  const workspaceId = requireString(
    commandInputStringSchema.safeParse(record.workspaceId),
    "workspaceId",
  );
  const targetBranch = requireString(
    commandInputStringSchema.safeParse(record.targetBranch),
    "targetBranch",
  );
  const workingDir = optionalString(
    commandInputOptionalStringSchema.safeParse(record.workingDir),
    "workingDir",
  );

  return workingDir ? { workspaceId, targetBranch, workingDir } : { workspaceId, targetBranch };
};

export const parseGitAbortConflictInput = (input: HostCommandArgs): GitAbortConflictInput => {
  const record = requireRecord(
    commandInputRecordSchema.safeParse(input),
    "Git conflict abort input",
  );
  const workspaceId = requireString(
    commandInputStringSchema.safeParse(record.workspaceId),
    "workspaceId",
  );
  const operation = gitConflictOperationSchema.parse(record.operation);
  const workingDir = optionalString(
    commandInputOptionalStringSchema.safeParse(record.workingDir),
    "workingDir",
  );

  return workingDir ? { workspaceId, operation, workingDir } : { workspaceId, operation };
};

export const parseGitDiffInput = (input: HostCommandArgs): GitDiffInput => {
  const record = requireRecord(commandInputRecordSchema.safeParse(input), "Git diff input");
  const workspaceId = requireString(
    commandInputStringSchema.safeParse(record.workspaceId),
    "workspaceId",
  );
  const targetBranch = optionalString(
    commandInputOptionalStringSchema.safeParse(record.targetBranch),
    "targetBranch",
  );
  const workingDir = optionalString(
    commandInputOptionalStringSchema.safeParse(record.workingDir),
    "workingDir",
  );

  const result: GitDiffInput = { workspaceId };
  if (targetBranch) {
    result.targetBranch = targetBranch;
  }
  if (workingDir) {
    result.workingDir = workingDir;
  }
  return result;
};

export const parseGitWorktreeStatusInput = (input: HostCommandArgs): GitWorktreeStatusInput => {
  const record = requireRecord(
    commandInputRecordSchema.safeParse(input),
    "Git worktree status input",
  );
  const workspaceId = requireString(
    commandInputStringSchema.safeParse(record.workspaceId),
    "workspaceId",
  );
  const targetBranch = requireString(
    commandInputStringSchema.safeParse(record.targetBranch),
    "targetBranch",
  );
  const diffScopeValue =
    record.diffScope === undefined || record.diffScope === null ? "target" : record.diffScope;
  const diffScope = gitDiffScopeSchema.safeParse(diffScopeValue);
  if (!diffScope.success) {
    throw new HostValidationError({
      message: `diffScope must be either 'target' or 'uncommitted', got: ${String(diffScopeValue)}`,
      field: "diffScope",
      cause: diffScope.error,
    });
  }
  const workingDir = optionalString(
    commandInputOptionalStringSchema.safeParse(record.workingDir),
    "workingDir",
  );

  const result: GitWorktreeStatusInput = {
    workspaceId,
    targetBranch,
    diffScope: diffScope.data,
  };
  if (workingDir) {
    result.workingDir = workingDir;
  }
  const readContext = optionalReadContext(record);
  if (readContext) result.readContext = readContext;
  return result;
};

/** A refresh ID lets the reads of one refresh share their Git checks. */
const optionalReadContext = (record: CommandInputRecord) => {
  if (record.readContext === undefined) return undefined;
  const parsed = gitReadContextSchema.safeParse(record.readContext);
  if (!parsed.success)
    throw new HostValidationError({ field: "readContext", message: parsed.error.message });
  return parsed.data;
};
