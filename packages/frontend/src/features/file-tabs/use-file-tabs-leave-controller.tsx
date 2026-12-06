import type { ArchiveFileDraft } from "@openducktor/frontend-core/operations/background-operation-store";
import type { ChatLinkedFile } from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  type ReactElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSessionViewActive } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { useWorkspacePreviewTransitionGuard } from "@/components/layout/workspace-preview-transition-guard";
import { FileDiscardDialog } from "./file-discard-dialog";
import { toast } from "sonner";
import { taskExecutionSelectedFileKey } from "@/components/features/agents/task-execution-file-explorer-model";
import { combinedLeavePolicy, type FileTabState, useFileTabRegistry } from "./file-tab-registry";

/** An action that leaves the files of the page. An archive gets the drafts that the user gave up. */
export type LeaveApply = (
  archiveDrafts?: readonly ArchiveFileDraft[],
) => void | Promise<void | boolean>;

export type LeaveOptions = {
  /** Drops the edits without a question. */
  force?: boolean;
  /** Keeps the edits until `apply` resolves true. */
  waitForSuccess?: boolean;
  kind?: "root_branch_switch" | "archive_chat";
};

export type FileTabsLeaveDialog = {
  open: boolean;
  /** The number of files with unsaved edits that the action leaves. */
  fileCount: number;
  isApplying: boolean;
  /** Cancels the action. It returns the file that the user edited last. */
  onKeepEditing: () => ChatLinkedFile | null;
  onDiscard: () => void;
};

export type FileTabsLeaveController = {
  requestContextTransition: (
    apply: LeaveApply,
    cancel?: () => void,
    options?: LeaveOptions,
  ) => void;
  /** Cancels a pending action, as Keep editing does, without a move of focus. */
  cancelPending: () => void;
  dialog: FileTabsLeaveDialog;
};

type PendingLeave = {
  apply: LeaveApply;
  cancel: (() => void) | null;
  options: LeaveOptions;
  ownerKey: string;
  includes: ((file: ChatLinkedFile) => boolean) | undefined;
  /** The copy cleanup of the owner, because the page can show another owner when the edits go. */
  onDiscardDrafts: FileTabsLeaveInput["onDiscardDrafts"];
};

type LeavePhase = "idle" | "waiting" | "asking" | "applying";

type FileTabsLeaveInput = {
  /** The task or chat that the page shows now. */
  ownerKey: string | null;
  /** The repository folder. A branch switch of the repository counts only its files. */
  repoPath: string | null;
  /** Drops copies of discarded edits that the page keeps elsewhere. */
  onDiscardDrafts?: ((drafts: readonly ArchiveFileDraft[]) => void) | undefined;
};

const unsavedStates = (states: readonly FileTabState[]): FileTabState[] =>
  states.filter((state) => state.leavePolicy !== "allow");

const draftsOf = (states: readonly FileTabState[]): ArchiveFileDraft[] =>
  states.flatMap((state) => (state.draft ? [state.draft] : []));

/**
 * Asks once before an action leaves the file tabs of the page, such as a switch to another session,
 * when files have unsaved edits. A running save makes the action wait until the save ends.
 */
export function useFileTabsLeaveController({
  ownerKey,
  repoPath,
  onDiscardDrafts,
}: FileTabsLeaveInput): FileTabsLeaveController {
  const registry = useFileTabRegistry();
  const latest = useRef({ ownerKey, repoPath, onDiscardDrafts });
  useLayoutEffect(() => {
    latest.current = { ownerKey, repoPath, onDiscardDrafts };
  });
  const pending = useRef<PendingLeave | null>(null);
  const [phase, setPhase] = useState<LeavePhase>("idle");
  const phaseRef = useRef<LeavePhase>("idle");
  const [fileCount, setFileCount] = useState(0);
  const moveTo = useCallback((next: LeavePhase) => {
    phaseRef.current = next;
    setPhase(next);
    // The dialog shows the count only for the action that asked.
    if (next === "idle") setFileCount(0);
  }, []);

  const statesOf = useCallback(
    (leave: Pick<PendingLeave, "ownerKey" | "includes">) =>
      registry.states(leave.ownerKey, leave.includes),
    [registry],
  );
  const discardEdits = useCallback(
    (leave: PendingLeave) => {
      const states = unsavedStates(statesOf(leave));
      registry.discard(
        leave.ownerKey,
        states.map((state) => taskExecutionSelectedFileKey(state.file)),
      );
      const drafts = draftsOf(states);
      if (drafts.length > 0) leave.onDiscardDrafts?.(drafts);
    },
    [registry, statesOf],
  );
  /**
   * Runs the action. Without edits to drop, it runs at once. With `discards`, the edits go when
   * the action succeeds.
   */
  const finish = useCallback(
    (leave: PendingLeave, discards: boolean) => {
      pending.current = null;
      if (leave.options.kind === "archive_chat") {
        // The archive keeps the drafts until it ends. The editors keep them too, so a failed
        // archive leaves them in their tabs. A done archive drops each draft that the user gave
        // up and did not change after, so a restored chat opens its files without them.
        moveTo("idle");
        const given = unsavedStates(statesOf(leave));
        void Promise.resolve(leave.apply(draftsOf(given))).then((archived) => {
          if (archived !== true) return;
          const unchanged = given.filter(
            (state) =>
              registry.read(leave.ownerKey, taskExecutionSelectedFileKey(state.file))?.draft ===
              state.draft,
          );
          if (unchanged.length === 0) return;
          registry.discard(
            leave.ownerKey,
            unchanged.map((state) => taskExecutionSelectedFileKey(state.file)),
          );
        });
        return;
      }
      if (!discards || !leave.options.waitForSuccess) {
        if (discards) discardEdits(leave);
        moveTo("idle");
        void leave.apply();
        return;
      }
      moveTo("applying");
      void Promise.resolve()
        .then(async () => (await leave.apply()) === true)
        .then((switched) => {
          if (switched) discardEdits(leave);
        })
        .catch((error) => {
          toast.error("Could not complete action", { description: errorMessage(error) });
        })
        .finally(() => moveTo("idle"));
    },
    [discardEdits, moveTo, registry, statesOf],
  );
  /** Asks, waits, or runs the pending action, from the current state of its files. */
  const advance = useCallback(
    (leave: PendingLeave) => {
      const states = statesOf(leave);
      const policy = combinedLeavePolicy(states);
      if (policy === "defer") {
        moveTo("waiting");
        return;
      }
      if (policy === "allow") {
        finish(leave, false);
        return;
      }
      if (leave.options.force) {
        finish(leave, true);
        return;
      }
      setFileCount(unsavedStates(states).length);
      moveTo("asking");
    },
    [finish, moveTo, statesOf],
  );

  const requestContextTransition = useCallback(
    (apply: LeaveApply, cancel?: () => void, options: LeaveOptions = {}) => {
      if (phaseRef.current === "applying") {
        cancel?.();
        return;
      }
      const owner = latest.current.ownerKey;
      if (owner === null) {
        void apply();
        return;
      }
      // A new action replaces the one that waits.
      pending.current?.cancel?.();
      const { repoPath: currentRepoPath, onDiscardDrafts: ownerDiscardDrafts } = latest.current;
      const leave: PendingLeave = {
        apply,
        cancel: cancel ?? null,
        options,
        ownerKey: owner,
        onDiscardDrafts: ownerDiscardDrafts,
        includes:
          options.kind === "root_branch_switch"
            ? (file) => file.access !== "local" && file.rootPath === currentRepoPath
            : undefined,
      };
      pending.current = leave;
      advance(leave);
    },
    [advance],
  );

  // A running save ends with a new policy, so a waiting action goes on.
  useEffect(() => {
    if (phase !== "waiting") return;
    return registry.subscribe(() => {
      const leave = pending.current;
      if (leave && phaseRef.current === "waiting") advance(leave);
    });
  }, [advance, phase, registry]);

  const keepEditing = useCallback((): ChatLinkedFile | null => {
    const leave = pending.current;
    if (!leave || phaseRef.current === "applying") return null;
    pending.current = null;
    moveTo("idle");
    leave.cancel?.();
    return unsavedStates(statesOf(leave))[0]?.file ?? null;
  }, [moveTo, statesOf]);
  const onDiscard = useCallback(() => {
    const leave = pending.current;
    if (leave && phaseRef.current === "asking") finish(leave, true);
  }, [finish]);
  const cancelPending = useCallback(() => {
    keepEditing();
  }, [keepEditing]);

  const dialog = useMemo<FileTabsLeaveDialog>(
    () => ({
      open: phase === "asking" || (phase === "applying" && fileCount > 0),
      fileCount,
      isApplying: phase === "applying",
      onKeepEditing: keepEditing,
      onDiscard,
    }),
    [fileCount, keepEditing, onDiscard, phase],
  );
  return useMemo(
    () => ({ requestContextTransition, cancelPending, dialog }),
    [cancelPending, dialog, requestContextTransition],
  );
}

/** Asks the file tabs of the shown page before a session, workspace, or branch change. */
export function useFileTabsLeaveGuard(controller: FileTabsLeaveController): void {
  const { register } = useWorkspacePreviewTransitionGuard();
  const isActive = useSessionViewActive();
  const { requestContextTransition, cancelPending } = controller;
  useEffect(
    () => (isActive ? register(requestContextTransition, cancelPending) : undefined),
    [cancelPending, isActive, register, requestContextTransition],
  );
}

/** The question of a leave action. Keep editing shows the file that the user edited last. */
export function FileTabsLeaveDialog({
  dialog,
  onShowFile,
}: {
  dialog: FileTabsLeaveDialog;
  /** Selects the tab of the file and puts focus in its editor. */
  onShowFile: (file: ChatLinkedFile) => void;
}): ReactElement {
  return (
    <FileDiscardDialog
      open={dialog.open}
      fileCount={dialog.fileCount}
      isApplyingTransition={dialog.isApplying}
      onKeepEditing={() => {
        const file = dialog.onKeepEditing();
        if (file) onShowFile(file);
      }}
      onDiscard={dialog.onDiscard}
    />
  );
}
