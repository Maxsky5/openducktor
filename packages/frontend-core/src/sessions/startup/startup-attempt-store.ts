import type {
  RunnerId,
  StartupOperationContext,
  StartupOperationSnapshot,
  StartupOwnership,
  StartupPreparedHandoff,
  StartupScope,
  StartupInstruction,
} from "@openducktor/contracts";
import type { HostConnection } from "../../connection/host-connection";
import { HostInvokeError } from "@openducktor/host-client";
import type { AgentChatComposerDraft } from "../../drafts/agent-chat-composer-draft";
import { errorMessage } from "../../lib/errors";
import { createListeners } from "../../lib/listeners";
import type { SessionNavigationTarget } from "../navigation/session-navigation-target";
import {
  canOpenStartupSession,
  isExpiredNotification,
  startupInstructionDelivered,
  startupIsPending,
  startupNavigationTarget,
} from "./startup-navigation";
import { startupHasWarningOrFailure } from "./startup-trace";

export type StartupAttemptStatus = {
  phase: "submitting" | "waiting" | "running" | "settling" | "ready" | "failed" | "canceled";
  successExpiresAt?: number;
};

export type StartupRecoveryAction = {
  kind: "retry_message" | "repair" | "retry" | "edit_choices";
  label: string;
  run: () => void | Promise<void>;
};

export type StartupPresentation = "dialog" | "inline" | "notification";

export type StartupAttempt = {
  id: string;
  /** The workspace and the runner of its checkout, which runs the session. */
  origin: { workspaceId: string; runnerId: RunnerId; scope: StartupScope };
  label: string;
  roleLabel?: string;
  status: StartupAttemptStatus;
  operations: readonly StartupOperationSnapshot[];
  ownership: StartupOwnership;
  instructionRequired: boolean;
  instruction?: StartupInstruction;
  submittedComposer?: AgentChatComposerDraft;
  prepared?: StartupPreparedHandoff;
  presentation: StartupPresentation;
  /**
   * The user closed the toast of a pending start. The toast shows again with the outcome, or when
   * the start leaves its notification.
   */
  toastHidden?: boolean;
  navigationTarget?: SessionNavigationTarget;
  recoveryActions?: readonly StartupRecoveryAction[];
  /** Blocks blind retry/edit actions when a dispatched failure lacked host confirmation. */
  recoveryBlocked?: boolean;
  error?: string;
};

type AttemptEntry = {
  attempt: StartupAttempt;
  operationIds: string[];
  completedOperationId: string | null;
  adoption: Promise<boolean> | null;
  warning: string | undefined;
  savedOperationIndex: number;
  instructionRetryOwned: boolean;
};

export type StartupAttemptStore = ReturnType<typeof createStartupAttemptStore>;

/** Transient starts belong to the connection that admitted them, never to a view or Query. */
export const createStartupAttemptStore = (
  host: HostConnection,
  preparation: {
    adopt: (snapshot: StartupOperationSnapshot) => Promise<void>;
    isCurrent: (id: string, handoff: StartupPreparedHandoff) => boolean;
    release: (id: string) => void;
    onWorkspaceOwnershipSaved?: (input: {
      workspaceId: string;
      record: Extract<
        Extract<StartupOwnership, { state: "saved" }>["target"],
        { kind: "workspace" }
      >["record"];
    }) => void;
  },
) => {
  const entries = new Map<string, AttemptEntry>();
  const inlineViewCounts = new Map<string, number>();
  const listeners = createListeners();
  let snapshot: readonly StartupAttempt[] = [];
  let disposed = false;
  let subscription: Promise<() => void> | null = null;
  let unsubscribe: (() => void) | null = null;
  const publish = () => {
    snapshot = [...entries.values()].map((entry) => entry.attempt);
    listeners.notify();
  };
  const update = (id: string, change: (current: StartupAttempt) => StartupAttempt) => {
    const entry = entries.get(id);
    if (!entry || disposed) return;
    const next = change(entry.attempt);
    // A hidden toast shows its outcome when the start ends.
    if (next.toastHidden && (!startupIsPending(next) || next.presentation !== "notification")) {
      const { toastHidden: _shown, ...shown } = next;
      entry.attempt = shown;
    } else {
      entry.attempt = next;
    }
    publish();
  };
  const release = (id: string) => {
    inlineViewCounts.delete(id);
    if (entries.delete(id)) {
      preparation.release(id);
      publish();
    }
  };
  const continueInBackground = (id: string) => {
    update(id, (attempt) =>
      attempt.origin.scope.kind === "task" || startupIsPending(attempt)
        ? { ...attempt, presentation: "notification" }
        : attempt,
    );
  };
  const returnToInline = (id: string) => {
    update(id, (attempt) =>
      attempt.presentation === "notification" ? { ...attempt, presentation: "inline" } : attempt,
    );
  };
  const notifyWorkspaceOwnershipSaved = (
    entry: AttemptEntry,
    ownership: StartupOwnership,
  ): void => {
    if (ownership.state !== "saved" || ownership.target.kind !== "workspace") return;
    preparation.onWorkspaceOwnershipSaved?.({
      workspaceId: entry.attempt.origin.workspaceId,
      record: ownership.target.record,
    });
  };
  const accept = (progress: StartupOperationSnapshot) => {
    if (disposed) return;
    const entry = entries.get(progress.context.startupAttemptId);
    if (!entry || !entry.operationIds.includes(progress.context.operationId)) return;
    if (progress.workspaceId !== entry.attempt.origin.workspaceId) return;
    const old = entry.attempt.operations.find(
      (operation) => operation.context.operationId === progress.context.operationId,
    );
    if (
      old &&
      (old.hostInstanceId !== progress.hostInstanceId || old.revision >= progress.revision)
    )
      return;
    const operations = entry.operationIds.flatMap((operationId) => {
      const operation =
        operationId === progress.context.operationId
          ? progress
          : entry.attempt.operations.find((item) => item.context.operationId === operationId);
      return operation ? [operation] : [];
    });
    const operationIndex = entry.operationIds.indexOf(progress.context.operationId);
    const newerSaved =
      progress.ownership.state === "saved" && operationIndex >= entry.savedOperationIndex;
    const preserveOwnership =
      (entry.attempt.ownership.state === "saved" || entry.attempt.recoveryBlocked) && !newerSaved;
    const ownership = preserveOwnership ? entry.attempt.ownership : progress.ownership;
    if (newerSaved) {
      entry.savedOperationIndex = operationIndex;
      notifyWorkspaceOwnershipSaved(entry, ownership);
    }
    const latestOperation = progress.context.operationId === entry.operationIds.at(-1);
    const ownsStatus =
      latestOperation && !entry.instructionRetryOwned && !entry.attempt.recoveryBlocked;
    let phase: StartupAttemptStatus["phase"] = entry.attempt.status.phase;
    // The explicit message retry or a blocked failure keeps its status across late host updates.
    if (ownsStatus) {
      if (progress.phase !== "completed") phase = progress.phase;
      else if (phase === "submitting") phase = "running";
    }
    const failure = progress.steps.find((step) => step.state === "failed")?.failure;
    const navigationTarget = startupNavigationTarget(entry.attempt, ownership);
    let instruction = entry.attempt.instruction;
    if (
      !entry.instructionRetryOwned &&
      !startupInstructionDelivered(instruction) &&
      (!entry.attempt.recoveryBlocked || startupInstructionDelivered(progress.instruction))
    ) {
      instruction = progress.instruction ?? instruction;
    }
    update(entry.attempt.id, (attempt) => ({
      ...attempt,
      operations,
      ownership,
      status: {
        ...attempt.status,
        phase,
      },
      ...(latestOperation && progress.prepared && { prepared: progress.prepared }),
      ...(navigationTarget && { navigationTarget }),
      ...(instruction && { instruction }),
      ...(ownsStatus && failure && { error: `${failure.message} ${failure.nextAction}` }),
    }));
    if (ownsStatus && ownership.state === "saved" && progress.prepared) {
      entry.adoption ??= preparation.adopt(progress).then(
        () => true,
        (cause: unknown) => {
          if (
            entries.get(entry.attempt.id) === entry &&
            entry.operationIds.at(-1) === progress.context.operationId
          )
            update(entry.attempt.id, (attempt) =>
              failedAttempt(attempt, errorMessage(cause), false),
            );
          return false;
        },
      );
      void entry.adoption.then((adopted) => {
        if (!adopted) return;
        const current = entries.get(entry.attempt.id);
        const latest = current?.attempt.operations.find(
          (operation) => operation.context.operationId === progress.context.operationId,
        );
        if (
          current !== entry ||
          current.operationIds.at(-1) !== progress.context.operationId ||
          latest?.revision !== progress.revision
        )
          return;
        if (!progress.prepared || !preparation.isCurrent(current.attempt.id, progress.prepared)) {
          update(current.attempt.id, (attempt) =>
            failedAttempt(
              attempt,
              "The session start is not confirmed. Check the session before you try again.",
              false,
            ),
          );
          return;
        }
        if (
          progress.phase === "completed" &&
          (!current.attempt.instructionRequired ||
            startupInstructionDelivered(current.attempt.instruction))
        )
          update(current.attempt.id, (attempt) => readyAttempt(attempt, current.warning));
      });
    }
  };
  const ensureSubscribed = (): Promise<void> => {
    if (disposed) return Promise.reject(new Error("The session start was closed."));
    subscription ??= host
      .subscribeStartupProgress((event) => {
        if ("__openducktorConnectionControl" in event) {
          if (event.kind !== "reconnected") return;
          if (event.hostChanged) {
            for (const id of entries.keys()) preparation.release(id);
            entries.clear();
            publish();
          }
          return;
        }
        accept(event.payload);
      })
      .then((stop) => {
        if (disposed) stop();
        else unsubscribe = stop;
        return stop;
      })
      .catch((cause: unknown) => {
        subscription = null;
        throw cause;
      });
    return subscription.then(() => undefined);
  };
  return {
    subscribe: listeners.subscribe,
    getSnapshot: () => snapshot,
    getAttempt: (id: string) => entries.get(id)?.attempt ?? null,
    isReadyForHandoff(id: string): boolean {
      const entry = entries.get(id);
      return (
        entry !== undefined &&
        entry.completedOperationId !== null &&
        entry.attempt.status.phase === "ready" &&
        entry.attempt.prepared !== undefined &&
        preparation.isCurrent(id, entry.attempt.prepared)
      );
    },
    begin(input: {
      origin: StartupAttempt["origin"];
      label: string;
      roleLabel?: string;
      presentation: StartupPresentation;
      instructionRequired?: boolean;
      submittedComposer?: AgentChatComposerDraft;
    }): string {
      if (disposed) throw new Error("The session start was closed.");
      const id = crypto.randomUUID();
      const baseAttempt: StartupAttempt = {
        id,
        origin: input.origin,
        label: input.label,
        ...(input.roleLabel && { roleLabel: input.roleLabel }),
        ...(input.submittedComposer && { submittedComposer: input.submittedComposer }),
        presentation: input.presentation,
        status: { phase: "submitting" },
        operations: [],
        ownership: { state: "unknown" },
        instructionRequired: input.instructionRequired ?? false,
      };
      const initialTarget = startupNavigationTarget(baseAttempt, baseAttempt.ownership);
      entries.set(id, {
        attempt: initialTarget ? { ...baseAttempt, navigationTarget: initialTarget } : baseAttempt,
        operationIds: [],
        completedOperationId: null,
        adoption: null,
        warning: undefined,
        savedOperationIndex: -1,
        instructionRetryOwned: false,
      });
      publish();
      return id;
    },
    async operation<T extends { startupProgress?: StartupOperationSnapshot | undefined }>(
      id: string,
      perform: (context: StartupOperationContext) => Promise<T>,
      { beforeDispatch }: { beforeDispatch?: () => Promise<void> } = {},
    ): Promise<T> {
      const entry = entries.get(id);
      if (!entry || disposed) throw new Error("The session start is no longer available.");
      const context = { startupAttemptId: id, operationId: crypto.randomUUID() };
      entry.completedOperationId = null;
      entry.adoption = null;
      entry.warning = undefined;
      entry.instructionRetryOwned = false;
      entry.operationIds.push(context.operationId);
      update(id, (attempt) => {
        const {
          error: _error,
          recoveryActions: _actions,
          recoveryBlocked: _blocked,
          ...rest
        } = attempt;
        return {
          ...rest,
          status: { ...attempt.status, phase: "submitting" },
        };
      });
      let dispatched = false;
      try {
        await ensureSubscribed();
        if (entries.get(id) !== entry || disposed)
          throw new Error("The connection changed during the session start.");
        if (beforeDispatch) {
          await beforeDispatch();
          if (entries.get(id) !== entry || disposed)
            throw new Error("The connection changed during the session start.");
        }
        dispatched = true;
        const result = await perform(context);
        if (result.startupProgress) accept(result.startupProgress);
        return result;
      } catch (cause) {
        const progress =
          cause instanceof HostInvokeError ? cause.failure?.startupProgress : undefined;
        if (progress) accept(progress);
        if (entries.get(id) !== entry || disposed) throw cause;
        update(id, (attempt) => {
          if (!progress && !startupIsPending(attempt)) {
            if (attempt.status.phase === "failed" && !attempt.error) {
              return { ...attempt, error: errorMessage(cause) };
            }
            return attempt;
          }
          const unconfirmed = !progress && dispatched;
          const failed = failedAttempt(attempt, errorMessage(cause), !unconfirmed);
          return {
            ...failed,
            ...(!dispatched &&
              attempt.ownership.state !== "saved" && {
                ownership: { state: "not_saved" as const },
              }),
            ...(progress?.phase === "canceled" && {
              status: { ...failed.status, phase: "canceled" as const },
            }),
          };
        });
        throw cause;
      }
    },
    setSaved(id: string, ownership: Extract<StartupOwnership, { state: "saved" }>) {
      const entry = entries.get(id);
      if (entry) {
        entry.savedOperationIndex = entry.operationIds.length - 1;
        notifyWorkspaceOwnershipSaved(entry, ownership);
      }
      update(id, (attempt) => {
        const navigationTarget = startupNavigationTarget(attempt, ownership);
        return { ...attempt, ownership, ...(navigationTarget && { navigationTarget }) };
      });
    },
    setSubmittedComposer(id: string, submittedComposer: AgentChatComposerDraft) {
      update(id, (attempt) => ({ ...attempt, submittedComposer }));
    },
    async complete(id: string, options?: { preparedOnly?: boolean }): Promise<void> {
      const entry = entries.get(id);
      if (!entry) return;
      const operationId = entry.operationIds.at(-1);
      const adopted = entry.adoption ? await entry.adoption : true;
      if (entries.get(id) !== entry || entry.operationIds.at(-1) !== operationId || !adopted)
        return;
      update(id, (attempt) => {
        if (
          attempt.ownership.state !== "saved" ||
          !attempt.prepared ||
          !preparation.isCurrent(id, attempt.prepared)
        ) {
          let message = "The session start is not confirmed.";
          if (attempt.instruction?.state === "accepted")
            message = "The message was sent, but the session start is not confirmed.";
          else if (attempt.instruction?.state === "queued")
            message = "The message is queued, but the session start is not confirmed.";
          return failedAttempt(
            attempt,
            [`${message} Check the session before you start or send again.`, entry.warning]
              .filter(Boolean)
              .join(" "),
            false,
          );
        }
        if (
          !options?.preparedOnly &&
          attempt.instructionRequired &&
          !startupInstructionDelivered(attempt.instruction)
        )
          return attempt;
        entry.completedOperationId = operationId ?? null;
        return readyAttempt(attempt, entry.warning);
      });
    },
    setInstruction(id: string, instruction: StartupInstruction) {
      update(id, (attempt) => ({ ...attempt, instruction }));
    },
    beginInstructionRetry(id: string): boolean {
      const entry = entries.get(id);
      if (!entry) return false;
      const { attempt } = entry;
      if (
        attempt.status.phase !== "failed" ||
        attempt.recoveryBlocked ||
        attempt.instruction?.state !== "not_sent"
      )
        return false;
      entry.instructionRetryOwned = true;
      update(id, (current) => {
        const { error: _error, recoveryActions: _actions, ...rest } = current;
        return {
          ...rest,
          instruction: { state: "submitting" },
          status: { ...current.status, phase: "submitting" },
        };
      });
      return true;
    },
    fail(id: string, message: string, allowRecovery = true) {
      update(id, (attempt) => failedAttempt(attempt, message, allowRecovery));
    },
    /**
     * Records a failure on an unsettled attempt, or attaches the failure text when a settled failed
     * snapshot carried no step failure (preserving its existing recovery state). Leaves
     * ready/canceled attempts and already-explained failures untouched.
     */
    recordFailure(id: string, message: string, allowRecovery = true) {
      update(id, (attempt) => {
        if (!startupIsPending(attempt)) {
          if (attempt.status.phase === "failed" && !attempt.error) {
            return { ...attempt, error: message };
          }
          return attempt;
        }
        return failedAttempt(attempt, message, allowRecovery);
      });
    },
    setWarning(id: string, error: string) {
      const entry = entries.get(id);
      if (entry) entry.warning = error;
      update(id, (attempt) => ({ ...attempt, error }));
    },
    rejectBeforeDispatch(id: string, message: string) {
      update(id, (attempt) => ({
        ...failedAttempt(attempt, message),
        ownership: attempt.ownership.state === "saved" ? attempt.ownership : { state: "not_saved" },
      }));
    },
    setRecoveryActions(id: string, recoveryActions: readonly StartupRecoveryAction[]) {
      update(id, (attempt) =>
        attempt.recoveryBlocked && recoveryActions.length > 0
          ? attempt
          : { ...attempt, recoveryActions },
      );
    },
    continueInBackground,
    returnToInline,
    /**
     * Acquires an inline-view lease for `id`. When the last lease releases without suppression,
     * a microtask grace window lets same-commit handoffs and StrictMode remounts keep ownership;
     * otherwise pending starts move to background notifications and clean ready summaries release.
     */
    attachInlineView(
      id: string,
      options?: { returnFromNotification?: boolean },
    ): (releaseOptions?: { suppressBackground?: boolean }) => void {
      inlineViewCounts.set(id, (inlineViewCounts.get(id) ?? 0) + 1);
      if (options?.returnFromNotification) {
        returnToInline(id);
      }
      let released = false;
      return (releaseOptions) => {
        if (released) return;
        released = true;
        const nextCount = (inlineViewCounts.get(id) ?? 0) - 1;
        if (nextCount <= 0) inlineViewCounts.delete(id);
        else inlineViewCounts.set(id, nextCount);
        if (releaseOptions?.suppressBackground) return;
        queueMicrotask(() => {
          if (disposed || (inlineViewCounts.get(id) ?? 0) > 0) return;
          const current = entries.get(id)?.attempt;
          if (!current || current.presentation !== "inline") return;
          if (startupIsPending(current)) {
            continueInBackground(id);
          } else if (current.status.phase === "ready" && !startupHasWarningOrFailure(current)) {
            release(id);
          }
        });
      };
    },
    /** Ends a settled start. A pending start keeps running, and its toast hides until it ends. */
    dismiss(id: string) {
      const attempt = entries.get(id)?.attempt;
      if (!attempt) return;
      if (!startupIsPending(attempt)) release(id);
      else if (attempt.presentation === "notification" && !attempt.toastHidden)
        update(id, (current) => ({ ...current, toastHidden: true }));
    },
    handoff(id: string): boolean {
      const attempt = entries.get(id)?.attempt;
      if (!canOpenStartupSession(attempt)) return false;
      if (attempt.presentation === "inline" && attempt.origin.scope.kind === "workspace")
        return true;
      if (attempt.status.phase === "ready") release(id);
      else update(id, (current) => ({ ...current, presentation: "notification" }));
      return true;
    },
    release,
    expireSuccess(now = Date.now()) {
      for (const attempt of snapshot) if (isExpiredNotification(attempt, now)) release(attempt.id);
    },
    dispose() {
      disposed = true;
      unsubscribe?.();
      for (const id of entries.keys()) preparation.release(id);
      entries.clear();
      inlineViewCounts.clear();
      publish();
      listeners.clear();
    },
  };
};

const failedAttempt = (
  attempt: StartupAttempt,
  error: string,
  allowRecovery = true,
): StartupAttempt => {
  const canRecover = allowRecovery && !attempt.recoveryBlocked;
  const { recoveryActions: _actions, recoveryBlocked: _blocked, ...retained } = attempt;
  const ownership =
    !canRecover && attempt.ownership.state === "not_saved"
      ? { state: "unknown" as const }
      : attempt.ownership;
  const instruction =
    !canRecover &&
    attempt.instructionRequired &&
    (attempt.instruction === undefined || attempt.instruction.state === "submitting")
      ? { state: "unknown" as const }
      : attempt.instruction;
  return {
    ...retained,
    ownership,
    ...(instruction && { instruction }),
    error,
    ...(canRecover && attempt.recoveryActions && { recoveryActions: attempt.recoveryActions }),
    ...(!canRecover && { recoveryBlocked: true }),
    status: {
      ...attempt.status,
      phase: "failed",
    },
  };
};

const readyAttempt = (attempt: StartupAttempt, warning?: string): StartupAttempt => {
  const { error: _error, recoveryActions: _actions, recoveryBlocked: _blocked, ...rest } = attempt;
  return {
    ...rest,
    ...(warning && { error: warning }),
    status: {
      phase: "ready",
      successExpiresAt: attempt.status.successExpiresAt ?? Date.now() + 10_000,
    },
  };
};
