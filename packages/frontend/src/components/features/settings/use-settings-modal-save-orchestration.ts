import {
  jsonValuesEqual,
  knownRuntimeKindValues,
  resolveRuntimeProfileId,
  type RuntimeKind,
  type RuntimeLifecycleImpact,
  type SettingsSnapshot,
  type SettingsSnapshotRuntimePreview,
  type SettingsSnapshotSaveInput,
  type WorkspaceRecord,
} from "@openducktor/contracts";
import type { ModelDefaults } from "@openducktor/core";
import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import {
  hasLiveSessions,
  RUNTIME_IMPACT_CHANGED_NOTICE,
  type RuntimeImpactActionResult,
  type RuntimeImpactReviewState,
  useRuntimeImpactReview,
} from "@/components/features/runtimes/runtime-impact-review";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import type { SettingsSaveOutcome } from "@/types/state-slices";
import { getSettingsSaveBlocker, type SettingsSaveValidation } from "./settings-modal-save-policy";
import type { RuntimeProfileConfirmEntry } from "./settings-runtime-profile-confirm-dialog";
import {
  findDefaultsUsingProfile,
  type PendingRuntimeProfileSecrets,
} from "./settings-runtime-profiles-model";
import { reportSettingsSaveFollowUps } from "./settings-save/runtime-settings-application";
import { prepareSettingsSnapshotForSave } from "./settings-save/settings-snapshot";

type UseSettingsModalSaveOrchestrationArgs = {
  runnerId: string | null;
  open: boolean;
  unavailableTargetError?: string | null;
  acknowledgeSave: (partial: boolean, submitted: SettingsSnapshotSaveInput) => void;
  retainDraft: () => void;
  loadedSnapshot: SettingsSnapshot | null;
  snapshotDraft: SettingsSnapshot | null;
  workspaces?: readonly WorkspaceRecord[];
  /** The global default models that only this runner has. They can name a profile. */
  runnerModels?: ModelDefaults | null;
  pendingSecrets?: PendingRuntimeProfileSecrets;
  clearPendingSecrets?: () => void;
  /** The shared settings files. A save writes them before the local settings. */
  sharedFiles: { dirty: boolean; save: () => Promise<void> };
  validation: SettingsSaveValidation;
  onRuntimeAvailabilityError: (runtimeKind: RuntimeKind) => void;
  /** Validates a save and returns the live sessions it would stop. It writes nothing. */
  previewSettingsSnapshotRuntime: (
    snapshot: SettingsSnapshotSaveInput,
  ) => Promise<SettingsSnapshotRuntimePreview>;
  saveSettingsSnapshot: (
    snapshot: SettingsSnapshotSaveInput,
    runtimeConfirmation?: string,
  ) => Promise<SettingsSaveOutcome>;
};

type SettingsModalSaveOrchestration = {
  /**
   * Live sessions that a save stops. The user confirms or cancels before anything is written.
   * Live session events keep the impact current while the review is open.
   */
  runtimeReview: RuntimeImpactReviewState | null;
  confirmRuntimeReview: () => void;
  cancelRuntimeReview: () => void;
  profileConfirmEntries: readonly RuntimeProfileConfirmEntry[] | null;
  confirmProfileConfirm: () => void;
  cancelProfileConfirm: () => void;
  isSaving: boolean;
  saveError: string | null;
  clearSaveError: () => void;
  submit: () => Promise<boolean>;
};

type ConfirmedSaveResult =
  | { type: "completed"; partial: boolean }
  | Extract<RuntimeImpactActionResult, { type: "impact_changed" }>;

const liveSessionCountForProfile = (
  impact: RuntimeLifecycleImpact | null,
  profileId: string,
  kind: RuntimeKind,
): number => {
  if (!impact) return 0;
  const matches = (entryKind: RuntimeKind, entryProfileId: string | undefined): boolean =>
    entryKind === kind && resolveRuntimeProfileId(entryKind, entryProfileId) === profileId;
  if (!impact.kinds.some((entry) => matches(entry.kind, entry.runtimeProfileId))) return 0;
  return impact.workspaces
    .flatMap((workspace) => workspace.sessions)
    .filter((session) => matches(session.ref.runtimeKind, session.runtimeProfileId)).length;
};

export const useSettingsModalSaveOrchestration = ({
  runnerId,
  open,
  unavailableTargetError,
  loadedSnapshot,
  snapshotDraft,
  workspaces = [],
  runnerModels = null,
  pendingSecrets = {},
  clearPendingSecrets,
  sharedFiles,
  validation,
  onRuntimeAvailabilityError,
  acknowledgeSave,
  retainDraft,
  previewSettingsSnapshotRuntime,
  saveSettingsSnapshot,
}: UseSettingsModalSaveOrchestrationArgs): SettingsModalSaveOrchestration => {
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [previousOpen, setPreviousOpen] = useState(open);
  const [profileConfirmEntries, setProfileConfirmEntries] = useState<
    readonly RuntimeProfileConfirmEntry[] | null
  >(null);
  const profileConfirmResolverRef = useRef<((confirmed: boolean) => void) | null>(null);
  const saveInFlightRef = useRef(false);
  const {
    review: runtimeReview,
    open: openRuntimeReview,
    confirm: confirmRuntimeReview,
    cancel: cancelRuntimeReview,
  } = useRuntimeImpactReview({ runnerId, kinds: knownRuntimeKindValues });

  const settleConfirm = useCallback((confirmed: boolean): void => {
    const resolve = profileConfirmResolverRef.current;
    profileConfirmResolverRef.current = null;
    setProfileConfirmEntries(null);
    resolve?.(confirmed);
  }, []);
  const confirmProfileConfirm = useCallback(() => settleConfirm(true), [settleConfirm]);
  const cancelProfileConfirm = useCallback(() => settleConfirm(false), [settleConfirm]);

  const askProfileConfirmation = useCallback(
    (entries: readonly RuntimeProfileConfirmEntry[]): Promise<boolean> =>
      new Promise<boolean>((resolve) => {
        profileConfirmResolverRef.current = resolve;
        setProfileConfirmEntries(entries);
      }),
    [],
  );

  /**
   * Saves with the confirmation of `impact`. A changed impact that stops live sessions needs a
   * new review. Any other changed impact is saved again once with its new confirmation.
   */
  const saveConfirmed = useCallback(
    async (
      snapshot: SettingsSnapshotSaveInput,
      impact: RuntimeLifecycleImpact | null,
    ): Promise<ConfirmedSaveResult> => {
      let confirmation = impact?.confirmation;
      for (let retried = false; ; retried = true) {
        const result = await saveSettingsSnapshot(snapshot, confirmation);
        if (result.type !== "runtime_impact_changed") {
          clearPendingSecrets?.();
          acknowledgeSave(result.type === "partial", snapshot);
          reportSettingsSaveFollowUps(
            result,
            (title, description) => toast.warning(title, { description }),
            snapshotDraft?.runtimeProfiles ?? loadedSnapshot?.runtimeProfiles,
          );
          return { type: "completed", partial: result.type === "partial" };
        }
        if (hasLiveSessions(result.impact))
          return { type: "impact_changed", impact: result.impact };
        if (retried)
          throw new Error(
            "The runtime changes of these settings changed again during the save. Wait until the runtimes finish starting or stopping, then save again.",
          );
        confirmation = result.impact.confirmation;
      }
    },
    [
      acknowledgeSave,
      clearPendingSecrets,
      loadedSnapshot?.runtimeProfiles,
      saveSettingsSnapshot,
      snapshotDraft?.runtimeProfiles,
    ],
  );

  /**
   * Saves the snapshot and resolves true only when every part saved. When the save removes a
   * profile or changes a login folder with saved sessions, asks confirmation first. When the save
   * stops live sessions, the user reviews them before anything is written.
   *
   * `writeSharedFiles` writes the shared settings files first. The host then checks the snapshot
   * without a write, and the files are written only after that check and the confirmations, so a
   * refused snapshot or a cancel leaves the files as they were.
   */
  const saveWithRuntimeReview = useCallback(
    async (
      snapshot: SettingsSnapshotSaveInput,
      writeSharedFiles: (() => Promise<void>) | null,
    ): Promise<boolean> => {
      const needsPreview =
        writeSharedFiles !== null ||
        Boolean(snapshot.global?.agentRuntimes || snapshot.global?.runtimeProfiles);
      const preview = needsPreview ? await previewSettingsSnapshotRuntime(snapshot) : null;
      const impact = preview?.impact ?? null;
      const sessionImpacts = (preview?.profileSessionImpacts ?? []).filter(
        (entry) => entry.reason === "remove" || entry.savedSessionCount > 0,
      );
      if (sessionImpacts.length > 0 && snapshotDraft) {
        const entries: RuntimeProfileConfirmEntry[] = sessionImpacts.map((entry) => ({
          impact: entry,
          affectedDefaults:
            entry.reason === "remove"
              ? findDefaultsUsingProfile(
                  snapshotDraft,
                  workspaces,
                  entry.runtimeProfileId,
                  runnerModels,
                )
              : [],
          liveSessionCount: liveSessionCountForProfile(
            impact,
            entry.runtimeProfileId,
            entry.runtimeKind,
          ),
        }));
        const confirmed = await askProfileConfirmation(entries);
        if (!confirmed) {
          return false;
        }
      }
      let sharedWrite = writeSharedFiles;
      const save = async (confirmed: RuntimeLifecycleImpact | null) => {
        if (sharedWrite) {
          await sharedWrite();
          sharedWrite = null;
        }
        return saveConfirmed(snapshot, confirmed);
      };
      let notice: string | null = null;
      if (impact === null || !hasLiveSessions(impact)) {
        const result = await save(impact);
        if (result.type === "completed") return !result.partial;
        notice = RUNTIME_IMPACT_CHANGED_NOTICE;
      }
      const completed = await openRuntimeReview({
        readImpact: async () => {
          const { impact: current } = await previewSettingsSnapshotRuntime(snapshot);
          if (!current) {
            throw new Error(
              "These settings no longer change a running runtime. Cancel, then save again.",
            );
          }
          return current;
        },
        run: (reviewed) => save(reviewed),
        notice,
      });
      return completed !== null && !completed.partial;
    },
    [
      askProfileConfirmation,
      openRuntimeReview,
      previewSettingsSnapshotRuntime,
      runnerModels,
      saveConfirmed,
      snapshotDraft,
      workspaces,
    ],
  );

  const clearSaveError = useCallback((): void => {
    setSaveError(null);
  }, []);

  if (previousOpen !== open) {
    setPreviousOpen(open);

    if (!open) {
      setSaveError(null);
      cancelRuntimeReview();
      cancelProfileConfirm();
    }
  }

  const submit = useCallback(async (): Promise<boolean> => {
    if (saveInFlightRef.current || !snapshotDraft || !loadedSnapshot) {
      return false;
    }

    if (unavailableTargetError) {
      retainDraft();
      setSaveError(unavailableTargetError);
      toast.error("Cannot save settings", { description: unavailableTargetError });
      return false;
    }
    const blocker = getSettingsSaveBlocker(validation);
    if (blocker) {
      const { reason } = blocker;
      setSaveError(reason);
      if (blocker.runtimeKind) {
        onRuntimeAvailabilityError(blocker.runtimeKind);
      }
      toast.error("Cannot save settings", {
        description: reason,
      });
      return false;
    }

    setSaveError(null);

    const localDirty =
      Object.keys(pendingSecrets).length > 0 || !jsonValuesEqual(loadedSnapshot, snapshotDraft);
    if (!localDirty && !sharedFiles.dirty) {
      return true;
    }

    saveInFlightRef.current = true;
    setIsSaving(true);

    try {
      const saveReadySnapshot = localDirty
        ? prepareSettingsSnapshotForSave(snapshotDraft, loadedSnapshot, pendingSecrets)
        : {};
      if (Object.keys(saveReadySnapshot).length === 0) {
        if (sharedFiles.dirty) await sharedFiles.save();
        if (localDirty) acknowledgeSave(false, saveReadySnapshot);
        return true;
      }
      // A failed shared save stops the save, so the local settings never apply without it.
      return await saveWithRuntimeReview(
        saveReadySnapshot,
        sharedFiles.dirty ? sharedFiles.save : null,
      );
    } catch (error: unknown) {
      retainDraft();
      const reason = errorMessage(error);
      setSaveError(reason);
      toast.error("Failed to save workspace settings", {
        description: reason,
      });
      return false;
    } finally {
      saveInFlightRef.current = false;
      setIsSaving(false);
    }
  }, [
    sharedFiles,
    loadedSnapshot,
    onRuntimeAvailabilityError,
    pendingSecrets,
    retainDraft,
    saveWithRuntimeReview,
    snapshotDraft,
    acknowledgeSave,
    validation,
    unavailableTargetError,
  ]);

  return {
    runtimeReview,
    confirmRuntimeReview,
    cancelRuntimeReview,
    profileConfirmEntries,
    confirmProfileConfirm,
    cancelProfileConfirm,
    isSaving,
    saveError,
    clearSaveError,
    submit,
  };
};
