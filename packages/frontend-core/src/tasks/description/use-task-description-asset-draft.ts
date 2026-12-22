import {
  TASK_ASSET_MAX_DESCRIPTION_ASSETS,
  type TaskAssetStageResult,
} from "@openducktor/contracts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { errorMessage } from "../../lib/errors";

export type TaskDescriptionAssetUpload = {
  id: string;
  fileName: string;
  status: "uploading" | "error";
  error?: string;
};

/** A picked image file. The platform reads it and shows its preview. */
export type TaskDescriptionAssetDraftFile = { name: string };

type DraftAsset = { previewUrl: string; workspaceId: string; revokePreviewUrl(url: string): void };
export type RetainedDescriptionAssets = Map<string, Map<string, DraftAsset>>;
type DescriptionAssetRetention = {
  drafts: RetainedDescriptionAssets;
  referencedAssetIds(draftKey: string): ReadonlySet<string>;
};

type UseTaskDescriptionAssetDraftInput<F extends TaskDescriptionAssetDraftFile> = {
  active: boolean;
  draftKey: string;
  workspaceId: string | null;
  /** Reads the asset IDs that the current description uses. Only a new upload calls it. */
  readReferencedAssetIds(): ReadonlySet<string>;
  stageImage(file: F): Promise<TaskAssetStageResult>;
  discardStaged(workspaceId: string, assetIds: string[]): Promise<void>;
  onDiscardError(cause: unknown): void;
  /** A URL that shows the local image until the save. */
  createPreviewUrl(file: F): string;
  /** Releases a URL from `createPreviewUrl`. */
  revokePreviewUrl(url: string): void;
  retention?: DescriptionAssetRetention;
};

/** The staged images that a save took from its draft. The save settles them when it ends. */
export type HandedOffDescriptionAssets = {
  readonly assetIds: string[];
  /** Discards the images that the saved description does not reference, and releases previews. */
  settleSaved(referencedAssetIds: ReadonlySet<string>): Promise<void>;
  /** Gives the images to the retained draft `ownerKey`, so its next editor shows them again. */
  retain(ownerKey: string): void;
  /** Discards every image and releases its preview. */
  discard(): Promise<void>;
};

/** The staged images of a draft and the actions that do not take a file. */
export type TaskDescriptionAssetDraftControls = {
  uploads: TaskDescriptionAssetUpload[];
  previews: ReadonlyMap<string, string>;
  isUploading: boolean;
  /** The assets that this draft staged and did not save or discard yet. */
  stagedAssetIds(): string[];
  discardAll(): Promise<void>;
  /**
   * Gives the staged images to a save that outlives the editor. The draft then owns no image, and
   * it does not change the retained images of its key when it closes.
   */
  handOff(): HandedOffDescriptionAssets;
};

export type TaskDescriptionAssetDraft<F> = TaskDescriptionAssetDraftControls & {
  stage(file: F): Promise<TaskAssetStageResult>;
};

type TaskDescriptionAssetDraftState = {
  contextKey: string | null;
  uploads: TaskDescriptionAssetUpload[];
  previews: ReadonlyMap<string, string>;
};

const emptyDraftState = (contextKey: string | null): TaskDescriptionAssetDraftState => ({
  contextKey,
  uploads: [],
  previews: new Map(),
});

/**
 * The description images that one editor staged on the host before the save. A save keeps the
 * referenced images, and closing or switching the draft discards the others.
 */
export const useTaskDescriptionAssetDraft = <F extends TaskDescriptionAssetDraftFile>({
  active,
  draftKey,
  workspaceId,
  readReferencedAssetIds,
  stageImage,
  discardStaged,
  onDiscardError,
  createPreviewUrl,
  revokePreviewUrl,
  retention,
}: UseTaskDescriptionAssetDraftInput<F>): TaskDescriptionAssetDraft<F> => {
  const stateContextKey = active && workspaceId ? `${workspaceId}:${draftKey}` : null;
  const [draftState, setDraftState] = useState<TaskDescriptionAssetDraftState>(() =>
    emptyDraftState(stateContextKey),
  );
  if (draftState.contextKey !== stateContextKey) {
    setDraftState(emptyDraftState(stateContextKey));
  }
  const assets = useRef(new Map<string, DraftAsset>());
  // The preview ports can change between renders without discarding the staged images.
  const previewPorts = useRef({ createPreviewUrl, revokePreviewUrl });
  useLayoutEffect(() => {
    previewPorts.current = { createPreviewUrl, revokePreviewUrl };
  }, [createPreviewUrl, revokePreviewUrl]);
  const context = useRef<{
    generation: number;
    key: string;
    stateKey: string;
    workspaceId: string;
  } | null>(null);
  const generation = useRef(0);
  const uploadSequence = useRef(0);
  const pendingUploads = useRef(new Map<number, number>());

  const clearAssetRefs = useCallback((): void => {
    for (const asset of assets.current.values()) {
      asset.revokePreviewUrl(asset.previewUrl);
    }
    assets.current.clear();
  }, []);

  const clearLocalAssets = useCallback((): void => {
    clearAssetRefs();
    setDraftState((current) => emptyDraftState(current.contextKey));
  }, [clearAssetRefs]);

  const discardAssetSnapshot = useCallback(
    async (snapshot: Array<[string, DraftAsset]>): Promise<void> => {
      const idsByWorkspace = new Map<string, string[]>();
      for (const [assetId, asset] of snapshot) {
        const ids = idsByWorkspace.get(asset.workspaceId) ?? [];
        ids.push(assetId);
        idsByWorkspace.set(asset.workspaceId, ids);
      }
      await Promise.all(
        Array.from(idsByWorkspace, ([assetWorkspaceId, assetIds]) =>
          discardStaged(assetWorkspaceId, assetIds),
        ),
      );
    },
    [discardStaged],
  );

  const releaseAssets = useCallback(
    (ownerKey: string | undefined): void => {
      const snapshot = Array.from(assets.current.entries());
      const referenced = ownerKey ? retention?.referencedAssetIds(ownerKey) : undefined;
      const kept = snapshot.filter(([id]) => referenced?.has(id));
      const discarded = snapshot.filter(([id]) => !referenced?.has(id));
      if (ownerKey && retention) {
        if (kept.length) retention.drafts.set(ownerKey, new Map(kept));
        else retention.drafts.delete(ownerKey);
      }
      for (const [, asset] of discarded) asset.revokePreviewUrl(asset.previewUrl);
      assets.current = new Map();
      if (discarded.length) void discardAssetSnapshot(discarded).catch(onDiscardError);
    },
    [discardAssetSnapshot, onDiscardError, retention],
  );

  useEffect(() => {
    generation.current += 1;
    const nextContext =
      active && workspaceId && stateContextKey
        ? {
            generation: generation.current,
            key: draftKey,
            stateKey: stateContextKey,
            workspaceId,
          }
        : null;
    const previousContext = context.current;
    context.current = nextContext;
    if (
      previousContext &&
      (!nextContext ||
        previousContext.key !== nextContext.key ||
        previousContext.workspaceId !== nextContext.workspaceId)
    ) {
      releaseAssets(previousContext.key);
    }
    if (nextContext) {
      const retained = retention?.drafts.get(nextContext.key);
      if (retained) {
        assets.current = new Map(retained);
      }
    }
  }, [active, draftKey, stateContextKey, workspaceId, releaseAssets, retention]);

  useEffect(
    () => () => {
      generation.current += 1;
      const ownerKey = context.current?.key;
      context.current = null;
      releaseAssets(ownerKey);
    },
    [releaseAssets],
  );

  const stage = useCallback(
    async (file: F): Promise<TaskAssetStageResult> => {
      const uploadContext = context.current;
      if (!uploadContext) {
        throw new Error("Select a workspace before adding task images.");
      }
      uploadSequence.current += 1;
      const uploadId = `${uploadContext.generation}:${uploadSequence.current}`;
      const referencedAssetIds = readReferencedAssetIds();
      let knownAssetCount = referencedAssetIds.size;
      for (const assetId of assets.current.keys()) {
        if (!referencedAssetIds.has(assetId)) {
          knownAssetCount += 1;
        }
      }
      const pendingUploadCount = pendingUploads.current.get(uploadContext.generation) ?? 0;
      if (knownAssetCount + pendingUploadCount >= TASK_ASSET_MAX_DESCRIPTION_ASSETS) {
        const message = `A task description may reference at most ${TASK_ASSET_MAX_DESCRIPTION_ASSETS} distinct task assets.`;
        setDraftState((current) => {
          const next =
            current.contextKey === uploadContext.stateKey
              ? current
              : emptyDraftState(uploadContext.stateKey);
          return {
            ...next,
            uploads: [
              ...next.uploads,
              { id: uploadId, fileName: file.name, status: "error", error: message },
            ],
          };
        });
        throw new Error(message);
      }
      pendingUploads.current.set(uploadContext.generation, pendingUploadCount + 1);
      setDraftState((current) => {
        const next =
          current.contextKey === uploadContext.stateKey
            ? current
            : emptyDraftState(uploadContext.stateKey);
        return {
          ...next,
          uploads: [...next.uploads, { id: uploadId, fileName: file.name, status: "uploading" }],
        };
      });

      try {
        const staged = await stageImage(file);
        const currentContext = context.current;
        if (
          !currentContext ||
          currentContext.generation !== uploadContext.generation ||
          currentContext.key !== uploadContext.key ||
          currentContext.workspaceId !== uploadContext.workspaceId
        ) {
          await discardStaged(uploadContext.workspaceId, [staged.assetId]);
          throw new Error("The task description draft changed before the image upload finished.");
        }

        const previewUrl = previewPorts.current.createPreviewUrl(file);
        assets.current.set(staged.assetId, {
          previewUrl,
          workspaceId: uploadContext.workspaceId,
          revokePreviewUrl: previewPorts.current.revokePreviewUrl,
        });
        setDraftState((current) =>
          current.contextKey === uploadContext.stateKey
            ? {
                ...current,
                previews: new Map(
                  Array.from(assets.current, ([assetId, asset]) => [assetId, asset.previewUrl]),
                ),
                uploads: current.uploads.filter((upload) => upload.id !== uploadId),
              }
            : current,
        );
        return staged;
      } catch (cause) {
        if (context.current?.generation === uploadContext.generation) {
          setDraftState((current) =>
            current.contextKey === uploadContext.stateKey
              ? {
                  ...current,
                  uploads: current.uploads.map((upload) =>
                    upload.id === uploadId
                      ? { ...upload, status: "error", error: errorMessage(cause) }
                      : upload,
                  ),
                }
              : current,
          );
        }
        throw cause;
      } finally {
        const remaining = (pendingUploads.current.get(uploadContext.generation) ?? 1) - 1;
        if (remaining === 0) {
          pendingUploads.current.delete(uploadContext.generation);
        } else {
          pendingUploads.current.set(uploadContext.generation, remaining);
        }
      }
    },
    [discardStaged, readReferencedAssetIds, stageImage],
  );

  const stagedAssetIds = useCallback((): string[] => Array.from(assets.current.keys()), []);

  const discardAll = useCallback(async (): Promise<void> => {
    const snapshot = Array.from(assets.current.entries());
    await discardAssetSnapshot(snapshot);
    clearLocalAssets();
    retention?.drafts.delete(draftKey);
  }, [clearLocalAssets, discardAssetSnapshot, retention, draftKey]);

  const handOff = useCallback((): HandedOffDescriptionAssets => {
    const handedOff = assets.current;
    assets.current = new Map();
    // The save owns the images now. A close of this draft must not discard them or clear the
    // retained images that a failed save gives back to the key.
    generation.current += 1;
    context.current = null;
    retention?.drafts.delete(draftKey);
    setDraftState((current) => emptyDraftState(current.contextKey));
    const releasePreviews = (): void => {
      for (const asset of handedOff.values()) asset.revokePreviewUrl(asset.previewUrl);
    };
    return {
      assetIds: Array.from(handedOff.keys()),
      settleSaved: async (referencedAssetIds) => {
        try {
          await discardAssetSnapshot(
            Array.from(handedOff).filter(([assetId]) => !referencedAssetIds.has(assetId)),
          );
        } finally {
          releasePreviews();
        }
      },
      retain: (ownerKey) => {
        if (handedOff.size > 0) retention?.drafts.set(ownerKey, handedOff);
      },
      discard: async () => {
        try {
          await discardAssetSnapshot(Array.from(handedOff));
        } finally {
          releasePreviews();
        }
      },
    };
  }, [discardAssetSnapshot, retention, draftKey]);

  const retainedAssets = active ? retention?.drafts.get(draftKey) : undefined;
  const retainedPreviews = useMemo(
    () => new Map(Array.from(retainedAssets ?? [], ([id, asset]) => [id, asset.previewUrl])),
    [retainedAssets],
  );

  return {
    uploads: draftState.uploads,
    previews: draftState.previews.size ? draftState.previews : retainedPreviews,
    isUploading: draftState.uploads.some((upload) => upload.status === "uploading"),
    stage,
    stagedAssetIds,
    discardAll,
    handOff,
  };
};
