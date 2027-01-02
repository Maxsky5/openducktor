import type {
  BackgroundOperationSnapshot,
  BackgroundOperationTarget,
  WorkspaceRef,
  WorkspaceSessionRefInput,
  WorkspaceTextFileReadResult,
} from "@openducktor/contracts";
import { BACKGROUND_OPERATION_EVENT_STREAM_NAME } from "@openducktor/contracts";
import { type BackgroundOperationInvocation, HostInvokeError } from "@openducktor/host-client";
import { HostChannelRequestError, isHostInvocationRefused } from "@openducktor/host-client/channel";
import type { HostConnection } from "../connection/host-connection";
import { errorMessage } from "../lib/errors";
import { createListeners } from "../lib/listeners";
import type { BackgroundOperationAction } from "./background-operation-presentation";
import { workspaceIdLabel } from "../workspaces/workspace-functions";

export type ArchiveFileDraft = {
  fileId: string;
  contents: string;
  baseline: Extract<WorkspaceTextFileReadResult, { kind: "text" }>;
  branch: string | null;
};

type Origin = {
  workspace: WorkspaceRef;
  target: BackgroundOperationTarget;
  action: BackgroundOperationAction;
  workspaceLabel?: string;
  targetLabel?: string;
  /** The unsaved file drafts that the user gave up for a chat archive. */
  archiveDrafts?: readonly ArchiveFileDraft[];
  /** Retained draft IDs carried over from a failed archive without discarding them on success. */
  retainedArchiveDraftFileIds?: readonly string[];
};

type Phase = "running" | "succeeded" | "failed" | "unconfirmed";

export type BackgroundAttempt = Omit<Origin, "archiveDrafts" | "retainedArchiveDraftFileIds"> & {
  id: string;
  phase: Phase;
  progress?: BackgroundOperationSnapshot;
  message?: string;
  failureDismissed?: boolean;
  /** The user closed the toast. The toast of a running operation shows again with its result. */
  toastDismissed?: boolean;
  archiveDraftFileIds?: readonly string[];
};

export type BackgroundOperationStore = ReturnType<typeof createBackgroundOperationStore>;

type OperationHandlers = {
  onSettled?: (attempt: BackgroundAttempt) => void;
  /** Runs for validated snapshots, including terminal evidence after a reply. */
  onProgress?: (progress: BackgroundOperationSnapshot) => void;
};

type WorkspaceIdentity = Pick<WorkspaceRef, "workspaceId">;

const SUCCESS_DURATION = 10_000;
const targetKey = ({
  workspace,
  target,
}: {
  workspace: WorkspaceIdentity;
  target: BackgroundOperationTarget;
}): string =>
  JSON.stringify([
    workspace.workspaceId,
    target.kind,
    target.kind === "task" ? target.taskId : target.sessionId,
  ]);

const matchesChat = (
  { workspace, target }: BackgroundAttempt,
  workspaceId: string,
  sessionId: string,
): boolean =>
  target.kind === "chat" && target.sessionId === sessionId && workspace.workspaceId === workspaceId;

export const backgroundAttemptOrigin = ({
  workspace,
  workspaceLabel,
  target,
  targetLabel,
}: BackgroundAttempt) =>
  `${workspaceLabel ?? workspaceIdLabel(workspace)} · ${targetLabel ?? (target.kind === "task" ? target.taskId : target.sessionId)}`;

export const BACKGROUND_UNKNOWN_MESSAGE =
  "The connection closed before the host replied. Check the result before you try again.";

export const createBackgroundOperationStore = (
  host: HostConnection,
  onSettled?: (attempt: BackgroundAttempt) => void,
) => {
  type Entry = OperationHandlers & {
    attempt: BackgroundAttempt;
    consentedArchiveDrafts?: readonly ArchiveFileDraft[];
    hostInstanceId?: string;
  };
  const entries = new Map<string, Entry>();
  // Navigation can return to an archived chat after its toast has gone.
  const completedArchives = new Set<string>();
  /** Changes only when an archive starts or ends, so progress renders no session list. */
  let archivingChats: readonly WorkspaceSessionRefInput[] = [];
  const archiveDrafts = new Map<string, ArchiveFileDraft>();
  const draftKey = (workspaceId: string, sessionId: string, fileId: string) =>
    JSON.stringify([workspaceId, sessionId, fileId]);
  const running = new Map<string, string>();
  const admissionError = (workspace: WorkspaceIdentity, target: BackgroundOperationTarget) => {
    if (disposed) return "The connection to the host closed.";
    return running.has(targetKey({ workspace, target }))
      ? "An operation is running for this target. Wait for it to finish."
      : null;
  };
  const listeners = createListeners();
  const expiry = new Map<string, ReturnType<typeof setTimeout>>();
  let snapshot: readonly BackgroundAttempt[] = [];
  let disposed = false;
  let subscription: Promise<() => void> | undefined;
  let stop: (() => void) | undefined;
  const publish = () => {
    snapshot = Array.from(entries.values(), (entry) => entry.attempt);
    listeners.notify();
  };
  const remove = (id: string) => {
    clearTimeout(expiry.get(id));
    entries.delete(id);
    expiry.delete(id);
    publish();
  };
  const finishSuccessToast = (id: string) => {
    const entry = entries.get(id);
    if (entry?.onProgress && entry.attempt.progress?.phase !== "succeeded") {
      clearTimeout(expiry.get(id));
      expiry.delete(id);
      entry.attempt = { ...entry.attempt, toastDismissed: true };
      publish();
    } else {
      remove(id);
    }
  };
  const expireSuccess = ({ id, phase, archiveDraftFileIds, toastDismissed }: BackgroundAttempt) => {
    if (phase === "succeeded" && !toastDismissed && !archiveDraftFileIds?.length && !expiry.has(id))
      expiry.set(
        id,
        setTimeout(() => finishSuccessToast(id), SUCCESS_DURATION),
      );
  };
  const settle = (entry: Entry, phase: Exclude<Phase, "running">, message?: string) => {
    if (disposed || entry.attempt.phase === "failed" || entry.attempt.phase === "succeeded") return;
    const { id } = entry.attempt;
    const key = targetKey(entry.attempt);
    if (running.get(key) === id) running.delete(key);
    const { message: _previousMessage, ...attempt } = entry.attempt;
    entry.attempt = {
      ...attempt,
      phase,
      toastDismissed: false,
    };
    if (message !== undefined) entry.attempt.message = message;
    const { archiveDraftFileIds, workspace, target } = attempt;
    if (target.kind === "chat" && phase === "succeeded") completedArchives.add(key);
    if (target.kind === "chat" && archiveDraftFileIds) {
      if (phase === "succeeded") {
        for (const consented of entry.consentedArchiveDrafts ?? []) {
          const key = draftKey(workspace.workspaceId, target.sessionId, consented.fileId);
          if (archiveDrafts.get(key) === consented) archiveDrafts.delete(key);
        }
      }
      const retained = archiveDraftFileIds.filter((fileId) =>
        archiveDrafts.has(draftKey(workspace.workspaceId, target.sessionId, fileId)),
      );
      if (retained.length > 0) entry.attempt.archiveDraftFileIds = retained;
      else delete entry.attempt.archiveDraftFileIds;
    }
    const notifySettled = entry.onSettled;
    if (phase !== "unconfirmed") {
      delete entry.consentedArchiveDrafts;
      delete entry.onSettled;
    }
    expireSuccess(entry.attempt);
    publish();
    onSettled?.(entry.attempt);
    notifySettled?.(entry.attempt);
  };
  const accept = (progress: BackgroundOperationSnapshot) => {
    const entry = entries.get(progress.operationId);
    if (!entry) return;
    const phase = entry.attempt.phase;
    const confirmed = phase === "failed" || phase === "succeeded";
    if (confirmed && progress.phase !== phase) return;
    if (entry.hostInstanceId !== undefined && progress.hostInstanceId !== entry.hostInstanceId)
      return;
    if (
      targetKey(progress) !== targetKey(entry.attempt) ||
      progress.revision <= (entry.attempt.progress?.revision ?? -1)
    )
      return;
    entry.hostInstanceId = progress.hostInstanceId;
    entry.attempt = { ...entry.attempt, progress };
    const notifyProgress = entry.onProgress;
    if (progress.phase !== "running") delete entry.onProgress;
    if (phase === "succeeded" && entry.attempt.toastDismissed) {
      remove(progress.operationId);
      notifyProgress?.(progress);
      return;
    }
    if (confirmed || progress.phase === "running") publish();
    else
      settle(
        entry,
        progress.phase,
        progress.phase === "failed" ? progress.failure.message : undefined,
      );
    notifyProgress?.(progress);
  };
  const subscribeBeforeDispatch = () => {
    subscription ??= host
      .subscribeBackgroundOperationProgress((event) => {
        if ("channel" in event) {
          accept(event.payload);
        } else if (
          event.kind === "reconnected" &&
          (event.hostChanged ||
            event.missedEventNames.includes(BACKGROUND_OPERATION_EVENT_STREAM_NAME))
        ) {
          for (const [id, entry] of entries) {
            if (entry.attempt.phase !== "succeeded") continue;
            delete entry.onProgress;
            if (entry.attempt.toastDismissed) remove(id);
          }
        }
      })
      .then((unsubscribe) => {
        if (disposed) unsubscribe();
        else stop = unsubscribe;
        return unsubscribe;
      })
      .catch((cause: unknown) => {
        subscription = undefined;
        throw cause;
      });
    return subscription;
  };
  return {
    admissionError,
    getArchiveDraft: (workspaceId: string, sessionId: string, fileId: string) =>
      archiveDrafts.get(draftKey(workspaceId, sessionId, fileId)),
    /** An unfinished archive can retain a file even when it started with a clean editor. */
    replaceArchiveDraft(
      workspaceId: string,
      sessionId: string,
      previous: ArchiveFileDraft | null,
      next?: ArchiveFileDraft,
    ) {
      const fileId = previous?.fileId ?? next?.fileId;
      if (!fileId || disposed) return;
      const key = draftKey(workspaceId, sessionId, fileId);
      const retained = archiveDrafts.get(key);
      if (retained && retained !== previous) return;
      if (!next) {
        if (!archiveDrafts.delete(key)) return;
        for (const entry of entries.values()) {
          const { attempt } = entry;
          const { archiveDraftFileIds } = attempt;
          if (!archiveDraftFileIds || !matchesChat(attempt, workspaceId, sessionId)) continue;
          const remaining = archiveDraftFileIds.filter((id) => id !== fileId);
          if (remaining.length === archiveDraftFileIds.length) continue;
          entry.attempt = { ...attempt, archiveDraftFileIds: remaining };
          expireSuccess(entry.attempt);
        }
        publish();
        return;
      }
      let hasPendingArchive = false;
      let changed = false;
      for (const entry of entries.values()) {
        const { attempt } = entry;
        if (
          (attempt.phase !== "running" && attempt.phase !== "unconfirmed") ||
          !matchesChat(attempt, workspaceId, sessionId)
        )
          continue;
        hasPendingArchive = true;
        const fileIds = attempt.archiveDraftFileIds ?? [];
        if (fileIds.includes(fileId)) continue;
        entry.attempt = { ...attempt, archiveDraftFileIds: [...fileIds, fileId] };
        changed = true;
      }
      if (!retained && !hasPendingArchive) return;
      archiveDrafts.set(key, next);
      if (changed) publish();
    },
    isRunning: (workspace: WorkspaceIdentity, target: BackgroundOperationTarget) =>
      running.has(targetKey({ workspace, target })),
    hasCompletedArchive(workspace: WorkspaceIdentity, sessionId: string) {
      return completedArchives.has(targetKey({ workspace, target: { kind: "chat", sessionId } }));
    },
    consumeCompletedArchive(workspace: WorkspaceIdentity, sessionId: string) {
      if (!completedArchives.delete(targetKey({ workspace, target: { kind: "chat", sessionId } })))
        return false;
      publish();
      return true;
    },
    getSnapshot: () => snapshot,
    /**
     * The chats whose archive this client runs. A chat stays here until `run` ends, also when the
     * success event comes before the reply, so the session lists never show it again in between.
     */
    getArchivingChats: () => archivingChats,
    subscribe: listeners.subscribe,
    async run<T>(
      origin: Origin,
      invoke: (tracking: BackgroundOperationInvocation) => Promise<T>,
      handlers?: OperationHandlers,
    ): Promise<T> {
      const refusal = admissionError(origin.workspace, origin.target);
      if (refusal) throw new Error(refusal);
      const key = targetKey(origin);
      if (origin.target.kind === "chat") completedArchives.delete(key);
      const id = crypto.randomUUID();
      const expectedHostEpoch = host.backgroundOperationHostEpoch?.();
      const { archiveDrafts: consented, retainedArchiveDraftFileIds, ...displayOrigin } = origin;
      const entry: Entry = {
        attempt: { ...displayOrigin, id, phase: "running" },
        ...(expectedHostEpoch && { hostInstanceId: expectedHostEpoch }),
        ...handlers,
      };
      if (origin.target.kind === "chat") {
        const fileIds = new Set<string>();
        if (consented && consented.length > 0) {
          entry.consentedArchiveDrafts = consented;
          for (const draft of consented) {
            fileIds.add(draft.fileId);
            archiveDrafts.set(
              draftKey(origin.workspace.workspaceId, origin.target.sessionId, draft.fileId),
              draft,
            );
          }
        }
        if (retainedArchiveDraftFileIds && retainedArchiveDraftFileIds.length > 0) {
          for (const fileId of retainedArchiveDraftFileIds) {
            if (
              archiveDrafts.has(
                draftKey(origin.workspace.workspaceId, origin.target.sessionId, fileId),
              )
            ) {
              fileIds.add(fileId);
            }
          }
        }
        if (fileIds.size > 0) {
          entry.attempt.archiveDraftFileIds = [...fileIds];
        }
      }
      entries.set(id, entry);
      running.set(key, id);
      const archivingChat: WorkspaceSessionRefInput | null =
        origin.target.kind === "chat"
          ? { workspaceId: origin.workspace.workspaceId, sessionId: origin.target.sessionId }
          : null;
      if (archivingChat) archivingChats = [...archivingChats, archivingChat];
      publish();

      let dispatched = false;
      try {
        await subscribeBeforeDispatch();
        if (disposed) throw new Error("The connection to the host closed.");
        const hostEpoch = entry.hostInstanceId ?? host.backgroundOperationHostEpoch?.();
        if (hostEpoch !== undefined) entry.hostInstanceId = hostEpoch;
        dispatched = true;
        const result = await invoke({
          operationId: id,
          ...(hostEpoch && { expectedHostEpoch: hostEpoch }),
        });
        settle(entry, "succeeded");
        return result;
      } catch (cause) {
        if (cause instanceof HostInvokeError && cause.operationProgress)
          accept(cause.operationProgress);
        const replied =
          cause instanceof HostInvokeError &&
          cause.cause instanceof HostChannelRequestError &&
          cause.cause.error.kind === "host";
        if (!dispatched || replied || isHostInvocationRefused(cause))
          settle(entry, "failed", errorMessage(cause));
        else settle(entry, "unconfirmed", BACKGROUND_UNKNOWN_MESSAGE);
        throw cause;
      } finally {
        if (archivingChat) {
          archivingChats = archivingChats.filter((chat) => chat !== archivingChat);
          listeners.notify();
        }
      }
    },
    /** Closes the toast. A running operation keeps running, and its toast shows again with the result. */
    dismissToast(id: string) {
      const entry = entries.get(id);
      if (!entry) return;
      if (entry.attempt.phase === "succeeded") {
        finishSuccessToast(id);
      } else if (entry.attempt.phase === "failed" && entry.attempt.failureDismissed) {
        remove(id);
      } else if (!entry.attempt.toastDismissed) {
        entry.attempt = { ...entry.attempt, toastDismissed: true };
        publish();
      }
    },
    dismissFailure(id: string) {
      const entry = entries.get(id);
      if (!entry || entry.attempt.phase !== "failed") return;
      if (entry.attempt.toastDismissed) remove(id);
      else {
        entry.attempt = { ...entry.attempt, failureDismissed: true };
        publish();
      }
    },
    dispose() {
      disposed = true;
      stop?.();
      for (const timer of expiry.values()) clearTimeout(timer);
      expiry.clear();
      entries.clear();
      completedArchives.clear();
      archivingChats = [];
      archiveDrafts.clear();
      running.clear();
      publish();
      listeners.clear();
    },
  };
};
