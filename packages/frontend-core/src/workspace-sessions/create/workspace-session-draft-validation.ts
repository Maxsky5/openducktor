import { sessionDraftLocation } from "../session-work-folder";
import {
  type BuiltinWorkspaceSessionRoleId,
  effectiveWorkspaceSessionTargetBranch,
  isBuiltinWorkspaceSessionRoleId,
  type CustomAgentRole,
  type GitBranch,
  type GitTargetBranch,
  type StartupOperationContext,
  type WorkspaceSessionLaunchRequest,
  workspaceSessionAllowsTargetBranch,
  workspaceSessionBranchNameSchema,
  type WorkspaceSessionWorktreeInput,
  workspaceSessionWorktreeInputSchema,
  type WorkspaceSessionWorktreesListResult,
} from "@openducktor/contracts";
import type {
  AgentDeliveryAvailability,
  AgentModelSelection,
  AgentUserMessagePart,
} from "@openducktor/core";
import type { AgentChatComposerDraft } from "../../drafts/agent-chat-composer-draft";
import {
  DEFAULT_WORKSPACE_SESSION_DRAFT_OPTIONS,
  type WorkspaceSessionDraftOptions,
} from "../../drafts/new-workspace-session-draft-store";
import { newSessionDraftBlockedReason } from "../../sessions/composer/system-slash-command-guard";
import { compactSessionMcpOverrides } from "../../session-mcp/session-mcp-overrides";
import {
  existingBranchError,
  INVALID_BRANCH_NAME,
  localWorktreeBranches,
  worktreeNameError,
  type WorkspaceSessionWorktreeFieldError,
} from "./workspace-session-worktree-rules";

export type DraftQueryReadState<Data> = {
  isPending: boolean;
  errorMessage: string | null;
  data: Data | undefined;
};

export type WorkspaceSessionDraftFieldErrors = {
  connection: string | null;
  repoConfig: string | null;
  runtime: string | null;
  role: string | null;
  targetBranch: string | null;
  branches: string | null;
  worktreeName: string | null;
  worktreeBranch: string | null;
  existingWorktree: string | null;
  composer: string | null;
};

export type WorkspaceSessionDraftValidationInput = {
  runnerId: string | null;
  workspaceId: string;
  isConnected: boolean;
  connectionBlockedReason?: string | null;
  options: WorkspaceSessionDraftOptions;
  composer: AgentChatComposerDraft;
  repoConfig: DraftQueryReadState<{ defaultTargetBranch: GitTargetBranch }>;
  roles: DraftQueryReadState<readonly CustomAgentRole[]>;
  branches: DraftQueryReadState<readonly GitBranch[]>;
  worktrees: DraftQueryReadState<WorkspaceSessionWorktreesListResult>;
  effectiveSelection: AgentModelSelection | null;
  selectedModelAvailable: boolean;
  isModelCatalogLoading?: boolean;
  runtimeSelectionError: string | null;
  hostValidationError: WorkspaceSessionWorktreeFieldError | null;
  /** The goal availability of the selected runtime, or null without a runtime. */
  goals: AgentDeliveryAvailability | null;
  /** Whether the connected host supports both `agent.assets.v1` and `session.mcp_servers.v1`. */
  supportsSessionMcp?: boolean;
};

/** The session ID that a draft reserves, and the diff comments that its first message carries. */
export type SessionReservation = Required<
  Pick<WorkspaceSessionLaunchRequest, "sessionId" | "firstMessageComments">
>;

export type WorkspaceSessionDraftValidation = {
  effectiveTargetBranch: GitTargetBranch | null;
  fieldErrors: WorkspaceSessionDraftFieldErrors;
  /** First actionable reason blocking submission, or null when ready to send. */
  sendBlockedReason: string | null;
  canSubmit: boolean;
  buildLaunchRequest: (input: {
    draftId: string;
    parts: AgentUserMessagePart[];
    startup?: StartupOperationContext;
    /** Set when the draft reserves the ID of its session. The host makes an ID without it. */
    reservation?: SessionReservation | undefined;
  }) => WorkspaceSessionLaunchRequest | null;
};

/**
 * Validates all draft creation options, query readiness, stale restored choices, connection
 * availability, and the system slash commands that a new session cannot start with.
 */
export function validateWorkspaceSessionDraft(
  input: WorkspaceSessionDraftValidationInput,
): WorkspaceSessionDraftValidation {
  const {
    workspaceId,
    isConnected,
    connectionBlockedReason,
    options,
    composer,
    repoConfig,
    roles,
    branches,
    worktrees,
    effectiveSelection,
    selectedModelAvailable,
    isModelCatalogLoading = false,
    runtimeSelectionError,
    hostValidationError,
    goals,
    supportsSessionMcp = true,
  } = input;

  const location = sessionDraftLocation({ workspaceId, options });
  const defaultTarget = repoConfig.data?.defaultTargetBranch ?? null;
  const effectiveTargetBranch = effectiveWorkspaceSessionTargetBranch(
    location,
    options.targetBranch,
    defaultTarget,
  );

  const connectionError = !input.runnerId
    ? (connectionBlockedReason ?? "Select a runner before starting a session.")
    : isConnected
      ? null
      : (connectionBlockedReason ?? "Wait for the host connection before starting a session.");

  const repoConfigError = repoConfig.errorMessage;

  const missingSelection =
    !effectiveSelection?.runtimeKind && !repoConfig.isPending && !isModelCatalogLoading;
  const runtimeError =
    runtimeSelectionError ??
    (effectiveSelection?.runtimeKind && !isModelCatalogLoading && !selectedModelAvailable
      ? "The selected model is no longer available for this runtime. Choose another model."
      : null);

  let roleError: string | null = null;
  const selectedRoleId = options.customAgentRoleId;
  // A built-in role needs no read of the custom roles.
  if (selectedRoleId === null || !isBuiltinWorkspaceSessionRoleId(selectedRoleId)) {
    if (roles.errorMessage !== null) {
      roleError = roles.errorMessage;
    } else if (
      selectedRoleId !== null &&
      roles.data &&
      !roles.data.some((role) => role.id === selectedRoleId)
    ) {
      roleError = "The selected custom role no longer exists. Choose another role or No role.";
    }
  }

  let targetBranchError: string | null = null;
  if (location === "session_folder") {
    // A session folder has no branch.
  } else if (
    options.targetBranch !== null &&
    !workspaceSessionAllowsTargetBranch(location, options.targetBranch)
  ) {
    targetBranchError = "Tracked upstream is available only for the current checkout.";
  } else if (!repoConfig.isPending && repoConfigError === null && effectiveTargetBranch === null) {
    targetBranchError = "Select a target branch for this worktree.";
  }

  const branchesError = location === "session_folder" ? null : branches.errorMessage;

  const localBranches = localWorktreeBranches(branches.data);
  let worktreeNameErr: string | null = null;
  let worktreeBranchErr: string | null = null;
  let existingWorktreeErr: string | null = null;

  if (location === "local_worktree") {
    worktreeNameErr = worktreeNameError(options.worktree.name, hostValidationError);
    if (options.worktree.mode === "from_name") {
      if (hostValidationError?.field === "worktree.branchName") {
        worktreeBranchErr = hostValidationError.message;
      } else if (
        options.worktree.branchName !== null &&
        options.worktree.branchName.trim().length > 0
      ) {
        const trimmed = options.worktree.branchName.trim();
        if (!workspaceSessionBranchNameSchema.safeParse(trimmed).success) {
          worktreeBranchErr = INVALID_BRANCH_NAME;
        } else if (localBranches.some((entry) => entry.name === trimmed)) {
          worktreeBranchErr = `Branch ${trimmed} already exists. Choose another name or use Existing branch.`;
        }
      }
    } else {
      if (branchesError) {
        worktreeBranchErr = branchesError;
      } else if (!options.worktree.branchName.trim()) {
        worktreeBranchErr = "Select a local branch for the new worktree.";
      } else if (
        !branches.isPending &&
        !localBranches.some((entry) => entry.name === options.worktree.branchName)
      ) {
        worktreeBranchErr = `Branch ${options.worktree.branchName} is no longer available. Select another local branch.`;
      } else {
        worktreeBranchErr = existingBranchError(
          options.worktree,
          localBranches,
          hostValidationError,
        );
      }
      if (!worktreeNameErr && options.worktree.name.trim().length === 0) {
        worktreeNameErr = "Enter a worktree directory name.";
      }
    }
  } else if (location === "existing_worktree") {
    if (worktrees.errorMessage !== null) {
      existingWorktreeErr = worktrees.errorMessage;
    } else if (!options.existingWorktreeDirectory) {
      existingWorktreeErr = "Select an existing worktree.";
    } else if (
      worktrees.data &&
      !worktrees.data.worktrees.some(
        (entry) => entry.workingDirectory === options.existingWorktreeDirectory,
      )
    ) {
      existingWorktreeErr =
        "The selected worktree is no longer registered. Choose another worktree or location.";
    }
  }

  const composerError = newSessionDraftBlockedReason(composer, goals);

  const fieldErrors: WorkspaceSessionDraftFieldErrors = {
    connection: connectionError,
    repoConfig: repoConfigError,
    runtime: runtimeError,
    role: roleError,
    targetBranch: targetBranchError,
    branches: branchesError,
    worktreeName: worktreeNameErr,
    worktreeBranch: worktreeBranchErr,
    existingWorktree: existingWorktreeErr,
    composer: composerError,
  };

  let pendingReason: string | null = null;
  if (repoConfig.isPending) {
    pendingReason = "Loading workspace settings...";
  } else if (isModelCatalogLoading) {
    pendingReason = "Loading models...";
  } else if (roles.isPending) {
    pendingReason = "Loading custom agent roles...";
  } else if (
    location === "local_worktree" &&
    options.worktree.mode === "from_branch" &&
    branches.isPending
  ) {
    pendingReason = "Loading repository branches...";
  } else if (location === "existing_worktree" && worktrees.isPending) {
    pendingReason = "Loading existing worktrees...";
  }

  const sendBlockedReason =
    connectionError ??
    composerError ??
    repoConfigError ??
    runtimeError ??
    (missingSelection ? "Select a runtime and model before sending." : null) ??
    roleError ??
    targetBranchError ??
    worktreeBranchErr ??
    worktreeNameErr ??
    existingWorktreeErr ??
    pendingReason;

  const canSubmit = sendBlockedReason === null;

  const buildLaunchRequest: WorkspaceSessionDraftValidation["buildLaunchRequest"] = ({
    draftId,
    parts,
    startup,
    reservation,
  }) => {
    if (!input.runnerId || !canSubmit || !effectiveSelection?.runtimeKind) return null;
    const mcpServerOverrides = supportsSessionMcp
      ? compactSessionMcpOverrides(options.mcpServerOverrides)
      : undefined;
    const baseFields = {
      runnerId: input.runnerId,
      workspaceId,
      draftId,
      ...reservation,
      runtimeKind: effectiveSelection.runtimeKind,
      selectedModel: { ...effectiveSelection, runtimeKind: effectiveSelection.runtimeKind },
      customAgentRoleId: options.customAgentRoleId,
      parts,
    };
    const base =
      mcpServerOverrides !== undefined ? { ...baseFields, mcpServerOverrides } : baseFields;
    const withoutTarget = startup ? { ...base, startup } : base;
    if (location === "session_folder") return { ...withoutTarget, location };
    if (!effectiveTargetBranch) return null;
    const withStartup = { ...withoutTarget, targetBranch: effectiveTargetBranch };
    if (options.location === "local_repo_root") {
      return { ...withStartup, location: "local_repo_root" };
    }
    if (options.location === "existing_worktree") {
      if (!options.existingWorktreeDirectory) return null;
      return {
        ...withStartup,
        location: "existing_worktree",
        existingWorktree: { workingDirectory: options.existingWorktreeDirectory },
      };
    }
    const normalizedWorktree =
      options.worktree.mode === "from_name" &&
      options.worktree.branchName !== null &&
      options.worktree.branchName.trim() === ""
        ? { ...options.worktree, branchName: null }
        : options.worktree;
    const parsedWorktree = workspaceSessionWorktreeInputSchema.safeParse(normalizedWorktree);
    if (!parsedWorktree.success) return null;
    return {
      ...withStartup,
      location: "local_worktree",
      worktree: parsedWorktree.data,
    };
  };

  return {
    effectiveTargetBranch,
    fieldErrors,
    sendBlockedReason,
    canSubmit,
    buildLaunchRequest,
  };
}

/** The options of a draft, with the reads that their check needs. */
export type WorkspaceSessionDraftChoices = Pick<
  WorkspaceSessionDraftValidationInput,
  "options" | "roles" | "branches" | "worktrees"
>;

const READ_NOT_NEEDED: DraftQueryReadState<never> = {
  isPending: false,
  errorMessage: null,
  data: undefined,
};

/**
 * The choices of a draft that starts at the repository root with one fixed built-in role, such as
 * a Workflow designer chat. A built-in role needs no custom role read, and the repository root
 * needs no branch or worktree read.
 */
export function repoRootRoleDraftChoices(
  roleId: BuiltinWorkspaceSessionRoleId,
): WorkspaceSessionDraftChoices {
  return {
    options: {
      ...DEFAULT_WORKSPACE_SESSION_DRAFT_OPTIONS,
      location: "local_repo_root",
      customAgentRoleId: roleId,
    },
    roles: READ_NOT_NEEDED,
    branches: READ_NOT_NEEDED,
    worktrees: READ_NOT_NEEDED,
  };
}

export function hasActiveNewWorktreeError(
  worktree: WorkspaceSessionWorktreeInput,
  fieldErrors: WorkspaceSessionDraftFieldErrors,
): string | null {
  if (worktree.mode === "from_name") {
    return fieldErrors.worktreeBranch ?? fieldErrors.worktreeName;
  }
  if (worktree.branchName.trim().length > 0 && fieldErrors.worktreeBranch) {
    return fieldErrors.worktreeBranch;
  }
  if (worktree.name.trim().length > 0 && fieldErrors.worktreeName) {
    return fieldErrors.worktreeName;
  }
  return null;
}
