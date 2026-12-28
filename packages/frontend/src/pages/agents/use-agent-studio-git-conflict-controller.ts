import type { SetGitActionError } from "./use-agent-studio-git-action-errors";
import type { RunnerWorkspaceRef } from "@openducktor/contracts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from "react";
import { toast } from "sonner";
import type {
  GitConflict,
  GitConflictAction,
  GitDiffRefresh,
} from "@openducktor/frontend-core/git/contracts";
import {
  detectedGitConflict,
  CONFLICT_ABORT_REFRESH_FAILED_TITLE,
  CONFLICT_ABORT_UNAVAILABLE_MESSAGE,
} from "@openducktor/frontend-core/git/conflicts/conflict-copy";
import {
  abortGitConflict,
  isAbortableGitConflict,
} from "@openducktor/frontend-core/git/conflicts/abort-git-conflict";
import {
  describeConflictRequestReceipt,
  GitConflictRequestCancelled,
  type ResolveGitConflict,
} from "@openducktor/frontend-core/git/conflicts/conflict-assistance";
import { CONFLICT_LOCK_REASON, toErrorMessage } from "./use-agent-studio-git-action-utils";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import { sameItems } from "@openducktor/frontend-core/lib/same-items";

type ConflictState = {
  localConflict: GitConflict | null;
  /** The repository and working directory where the local conflict happened. */
  directoryKey: string | null;
  snapshotKey: string | null;
  action: GitConflictAction;
  openNonce: number;
  closeNonce: number;
};

type ConflictEvent =
  | {
      type: "capture_conflict";
      conflict: GitConflict;
      directoryKey: string;
      snapshotKey: string | null;
    }
  | {
      type: "replace_conflict";
      conflict: GitConflict;
      snapshotKey: string | null;
    }
  | {
      type: "clear_local_conflict";
    }
  | {
      type: "start_action";
      action: Exclude<GitConflictAction, null>;
    }
  | {
      type: "finish_action";
    };

type UseAgentStudioGitConflictControllerArgs = {
  contextKey?: string;
  isCurrentContext: () => boolean;
  /** The key of the Git folder of the actions: its runner, workspace, and folder. */
  directoryKey: string;
  checkout: RunnerWorkspaceRef | null;
  workingDir: string | null;
  branch: string | null;
  detectedConflict?: GitConflict | null;
  detectedConflictedFiles: string[];
  worktreeStatusSnapshotKey: string | null;
  refreshDiffData: GitDiffRefresh;
  clearActionErrors: () => void;
  setActionError: SetGitActionError;
  onResolveGitConflict?: ResolveGitConflict | undefined;
  assistanceContextKey?: string;
  conflictRecipientLabel?: string;
  conflictAssistanceBlockedReason?: string | null;
};

export function useAgentStudioGitConflictController({
  directoryKey,
  isCurrentContext,
  contextKey,
  checkout,
  workingDir,
  branch,
  detectedConflict = null,
  detectedConflictedFiles,
  worktreeStatusSnapshotKey,
  refreshDiffData,
  clearActionErrors,
  setActionError,
  onResolveGitConflict,
  assistanceContextKey = "",
  conflictRecipientLabel = "agent",
  conflictAssistanceBlockedReason = null,
}: UseAgentStudioGitConflictControllerArgs) {
  const host = useHostClient();
  const [state, dispatch] = useReducer(reducer, initialState);
  const isHandlingGitConflict = state.action !== null;
  // Each switch of the directory or context, and the unmount, make the running requests out of date.
  const selectionVersion = useRef(0);
  useLayoutEffect(
    () => () => {
      selectionVersion.current += 1;
    },
    [directoryKey, contextKey, assistanceContextKey],
  );
  // Keep a command's conflict in the directory where it ran.
  const localConflict = state.directoryKey === directoryKey ? state.localConflict : null;

  const fallbackDetectedConflict = useMemo(
    () => detectedGitConflict({ branch, conflictedFiles: detectedConflictedFiles, workingDir }),
    [branch, detectedConflictedFiles, workingDir],
  );

  const effectiveDetectedConflict = detectedConflict ?? fallbackDetectedConflict;

  const activeGitConflict = localConflict ?? effectiveDetectedConflict;
  const isGitActionsLocked = activeGitConflict != null;
  const gitActionsLockReason = activeGitConflict != null ? CONFLICT_LOCK_REASON : null;
  const showLockReasonBanner = isGitActionsLocked;

  useEffect(() => {
    if (localConflict == null || isHandlingGitConflict || worktreeStatusSnapshotKey == null) {
      return;
    }

    if (state.snapshotKey === worktreeStatusSnapshotKey) {
      return;
    }

    const conflictedFiles = effectiveDetectedConflict?.conflictedFiles ?? detectedConflictedFiles;
    if (conflictedFiles.length > 0) {
      // A status read can report a generic rebase and omit the original command's details.
      const refreshedConflict =
        detectedConflict && effectiveDetectedConflict
          ? {
              ...effectiveDetectedConflict,
              operation: localConflict.operation ?? effectiveDetectedConflict.operation,
              currentBranch: localConflict.currentBranch ?? effectiveDetectedConflict.currentBranch,
              targetBranch: localConflict.targetBranch || effectiveDetectedConflict.targetBranch,
              output: localConflict.output || effectiveDetectedConflict.output,
              workingDir: localConflict.workingDir ?? effectiveDetectedConflict.workingDir,
            }
          : null;
      if (refreshedConflict != null && !sameConflict(localConflict, refreshedConflict)) {
        dispatch({
          type: "replace_conflict",
          conflict: refreshedConflict,
          snapshotKey: worktreeStatusSnapshotKey,
        });
        return;
      }

      dispatch({
        type: "replace_conflict",
        conflict: sameFiles(localConflict.conflictedFiles, conflictedFiles)
          ? localConflict
          : { ...localConflict, conflictedFiles },
        snapshotKey: worktreeStatusSnapshotKey,
      });
      return;
    }

    dispatch({ type: "clear_local_conflict" });
  }, [
    detectedConflictedFiles,
    detectedConflict,
    effectiveDetectedConflict,
    localConflict,
    state.snapshotKey,
    isHandlingGitConflict,
    worktreeStatusSnapshotKey,
  ]);

  const captureFreshConflict = useCallback(
    (conflict: GitConflict) => {
      if (!isCurrentContext()) return;
      dispatch({
        type: "capture_conflict",
        conflict,
        directoryKey,
        snapshotKey: worktreeStatusSnapshotKey,
      });
    },
    [isCurrentContext, directoryKey, worktreeStatusSnapshotKey],
  );

  const abortConflict = useCallback(async (): Promise<void> => {
    if (!activeGitConflict) {
      return;
    }

    if (!checkout) {
      setActionError("rebase", "Cannot abort the git conflict because no repository is selected.");
      return;
    }

    if (!isAbortableGitConflict(activeGitConflict)) {
      setActionError("rebase", CONFLICT_ABORT_UNAVAILABLE_MESSAGE);
      return;
    }
    const version = selectionVersion.current;
    const isCurrentSelection = () => selectionVersion.current === version;
    dispatch({ type: "start_action", action: "abort" });
    try {
      const result = await abortGitConflict(host, checkout, activeGitConflict);
      if (result.kind === "failed") {
        const message = toErrorMessage(result.error, "Failed to abort the git conflict.");
        if (isCurrentSelection()) {
          setActionError("rebase", message);
          toast.error(result.title, { description: message });
        }
        return;
      }
      if (isCurrentSelection()) {
        clearActionErrors();
        dispatch({ type: "clear_local_conflict" });
        toast.success(result.title);
      }

      try {
        await refreshDiffData("soft");
      } catch (error) {
        const message = toErrorMessage(error, "Git conflict was aborted, but diff refresh failed.");
        if (isCurrentSelection()) {
          setActionError("rebase", message);
          toast.error(CONFLICT_ABORT_REFRESH_FAILED_TITLE, { description: message });
        }
      }
    } finally {
      dispatch({ type: "finish_action" });
    }
  }, [host, activeGitConflict, clearActionErrors, refreshDiffData, checkout, setActionError]);

  const askForHelp = useCallback(async (): Promise<void> => {
    if (!activeGitConflict) {
      return;
    }

    if (!onResolveGitConflict) {
      setActionError(
        "rebase",
        `Cannot contact ${conflictRecipientLabel}. Select a saved session and try again.`,
      );
      return;
    }

    if (
      conflictAssistanceBlockedReason ||
      !activeGitConflict.operation ||
      !activeGitConflict.workingDir
    ) {
      setActionError(
        "rebase",
        conflictAssistanceBlockedReason ??
          "Restore the Git conflict operation and directory before asking for assistance.",
      );
      return;
    }
    const version = selectionVersion.current;
    const assertCurrent = () => {
      if (selectionVersion.current !== version) throw new GitConflictRequestCancelled();
    };
    dispatch({ type: "start_action", action: "ask_builder" });
    try {
      const receipt = await onResolveGitConflict(activeGitConflict, assertCurrent);
      assertCurrent();
      if (!receipt) return;
      clearActionErrors();
      const outcome = describeConflictRequestReceipt(receipt, conflictRecipientLabel);
      if (outcome.kind === "sent") {
        toast.success(outcome.title);
      } else {
        setActionError("rebase", outcome.message);
        toast.error(outcome.title, { description: outcome.message });
      }
    } catch (error) {
      if (error instanceof GitConflictRequestCancelled || selectionVersion.current !== version)
        return;
      const message = toErrorMessage(
        error,
        `Failed to contact ${conflictRecipientLabel}. Reopen the session and try again.`,
      );
      setActionError("rebase", message);
      toast.error(`Failed to contact ${conflictRecipientLabel}`, { description: message });
    } finally {
      dispatch({ type: "finish_action" });
    }
  }, [
    activeGitConflict,
    clearActionErrors,
    onResolveGitConflict,
    conflictAssistanceBlockedReason,
    conflictRecipientLabel,
    setActionError,
  ]);

  return {
    activeGitConflict,
    isHandlingGitConflict,
    gitConflictAction: state.action,
    gitConflictAutoOpenNonce: state.openNonce,
    gitConflictCloseNonce: state.closeNonce,
    isGitActionsLocked,
    gitActionsLockReason,
    showLockReasonBanner,
    captureFreshConflict,
    abortGitConflict: abortConflict,
    askBuilderToResolveGitConflict: askForHelp,
  };
}

const initialState: ConflictState = {
  localConflict: null,
  directoryKey: null,
  snapshotKey: null,
  action: null,
  openNonce: 0,
  closeNonce: 0,
};

const sameFiles = (left: string[], right: string[]): boolean =>
  sameItems(left.toSorted(), right.toSorted());

const sameConflict = (left: GitConflict, right: GitConflict): boolean => {
  return (
    left.operation === right.operation &&
    left.currentBranch === right.currentBranch &&
    left.targetBranch === right.targetBranch &&
    left.output === right.output &&
    left.workingDir === right.workingDir &&
    sameFiles(left.conflictedFiles, right.conflictedFiles)
  );
};

function reducer(state: ConflictState, event: ConflictEvent): ConflictState {
  switch (event.type) {
    case "capture_conflict":
      return {
        ...state,
        localConflict: event.conflict,
        directoryKey: event.directoryKey,
        snapshotKey: event.snapshotKey,
        openNonce: state.openNonce + 1,
      };
    case "replace_conflict":
      return {
        ...state,
        localConflict: event.conflict,
        snapshotKey: event.snapshotKey,
      };
    case "clear_local_conflict":
      return {
        ...state,
        localConflict: null,
        directoryKey: null,
        snapshotKey: null,
        closeNonce: state.closeNonce + 1,
      };
    case "start_action":
      return {
        ...state,
        action: event.action,
      };
    case "finish_action":
      return {
        ...state,
        action: null,
      };
  }
}
