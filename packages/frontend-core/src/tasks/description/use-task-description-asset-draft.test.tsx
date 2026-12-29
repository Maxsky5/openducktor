import "../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import {
  TASK_ASSET_MAX_DESCRIPTION_ASSETS,
  type TaskAssetStageResult,
} from "@openducktor/contracts";
import { act } from "@testing-library/react";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { useTaskDescriptionAssetDraft } from "./use-task-description-asset-draft";

const workspaceId = "9f66372b-e956-47f4-af2f-77e0df2ad4e1";
const staged: TaskAssetStageResult = {
  assetId: "550e8400-e29b-41d4-a716-446655440000",
  scope: "description",
  originalName: "diagram.png",
  verifiedMediaType: "image/png",
  byteSize: 3,
};
type TestImage = { name: string };
const imageFile = (name: string): TestImage => ({ name });

type DraftInput = Parameters<typeof useTaskDescriptionAssetDraft<TestImage>>[0];
/** Renders the hook. The defaults keep their identity, because new ports discard the images. */
const renderDraft = (overrides: Partial<DraftInput> = {}) => {
  const input: DraftInput = {
    active: true,
    draftKey: "task-1",
    workspaceId,
    readReferencedAssetIds: () => new Set<string>(),
    stageImage: async () => staged,
    discardStaged: async () => {},
    onDiscardError: () => {},
    createPreviewUrl: (file) => `preview:${file.name}`,
    revokePreviewUrl: () => {},
    ...overrides,
  };
  return createHookHarness(
    (props: Partial<DraftInput>) => useTaskDescriptionAssetDraft<TestImage>({ ...input, ...props }),
    {},
  );
};

describe("useTaskDescriptionAssetDraft", () => {
  test("tracks upload progress and keeps per-file errors", async () => {
    const deferred = Promise.withResolvers<TaskAssetStageResult>();
    const stageImage = mock(async () => deferred.promise);
    const discardStaged = mock(async () => {});
    const harness = renderDraft({ stageImage, discardStaged });

    await harness.mount();
    const file = imageFile("diagram.png");
    let upload: Promise<TaskAssetStageResult> | undefined;
    await harness.run((value) => {
      upload = value.stage(file);
    });

    expect(harness.getLatest().isUploading).toBe(true);
    expect(harness.getLatest().uploads).toEqual([
      expect.objectContaining({ fileName: "diagram.png", status: "uploading" }),
    ]);

    await act(async () => {
      deferred.resolve(staged);
      await upload;
    });
    expect(harness.getLatest().isUploading).toBe(false);
    expect([...harness.getLatest().previews.keys()]).toEqual([staged.assetId]);
    await harness.unmount();
  });

  test("discards an upload that completes after a task switch", async () => {
    const deferred = Promise.withResolvers<TaskAssetStageResult>();
    const stageImage = mock(async () => deferred.promise);
    const discardStaged = mock(async () => {});
    const harness = renderDraft({ stageImage, discardStaged });

    await harness.mount();
    const file = imageFile("late.png");
    let upload: Promise<TaskAssetStageResult> | undefined;
    await harness.run((value) => {
      upload = value.stage(file);
    });
    await harness.update({ draftKey: "task-2" });

    deferred.resolve({ ...staged, originalName: "late.png" });
    await expect(upload).rejects.toThrow("draft changed");
    expect(discardStaged).toHaveBeenCalledWith(workspaceId, [staged.assetId]);
    expect(harness.getLatest().previews.size).toBe(0);
    await harness.unmount();
  });

  test("hands the staged images to a save and keeps them through the close of the draft", async () => {
    const stageImage = mock(async () => staged);
    const discardStaged = mock(async () => {});
    const revokePreview = mock((_url: string) => {});
    const harness = renderDraft({ stageImage, discardStaged, revokePreviewUrl: revokePreview });

    try {
      await harness.mount();
      await harness.run(async (value) => {
        await value.stage(imageFile("diagram.png"));
      });
      expect(harness.getLatest().previews.get(staged.assetId)).toBe("preview:diagram.png");

      let handedOff: ReturnType<ReturnType<typeof harness.getLatest>["handOff"]> | undefined;
      // A save hands the images off and closes the form in one event.
      await act(async () => {
        handedOff = harness.getLatest().handOff();
        await harness.update({ active: false });
      });
      expect([...(handedOff?.keys() ?? [])]).toEqual([staged.assetId]);
      // The closing editor keeps showing the image during its exit.
      expect(harness.getLatest().previews.get(staged.assetId)).toBe("preview:diagram.png");
      expect(discardStaged).not.toHaveBeenCalled();
      expect(revokePreview).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("keeps an actionable per-file error when staging fails", async () => {
    const stageImage = mock(async () => {
      throw new Error("The image content does not match its media type.");
    });
    const harness = renderDraft({ stageImage });

    await harness.mount();
    await harness.run(async (value) => {
      await expect(value.stage(imageFile("spoofed.png"))).rejects.toThrow("does not match");
    });
    expect(harness.getLatest().uploads).toEqual([
      expect.objectContaining({
        fileName: "spoofed.png",
        status: "error",
        error: "The image content does not match its media type.",
      }),
    ]);
    await harness.unmount();
  });

  test("rejects an upload before staging when the description is at its asset limit", async () => {
    const stageImage = mock(async () => staged);
    const referencedAssetIds = new Set(
      Array.from({ length: TASK_ASSET_MAX_DESCRIPTION_ASSETS }, (_, index) => `asset-${index}`),
    );
    const harness = renderDraft({ stageImage, readReferencedAssetIds: () => referencedAssetIds });

    await harness.mount();
    await harness.run(async (value) => {
      await expect(value.stage(imageFile("excess.png"))).rejects.toThrow(
        `at most ${TASK_ASSET_MAX_DESCRIPTION_ASSETS}`,
      );
    });
    expect(stageImage).not.toHaveBeenCalled();
    await harness.unmount();
  });

  test("reserves the last asset slot across concurrent uploads", async () => {
    const deferred = Promise.withResolvers<TaskAssetStageResult>();
    const discardStaged = mock(async () => {});
    const stageImage = mock(() => {
      if (stageImage.mock.calls.length > 1) {
        return Promise.reject(new Error("stageImage was called after the upload limit was full."));
      }
      return deferred.promise;
    });
    const referencedAssetIds = new Set(
      Array.from({ length: TASK_ASSET_MAX_DESCRIPTION_ASSETS - 1 }, (_, index) => `asset-${index}`),
    );
    const harness = renderDraft({
      stageImage,
      discardStaged,
      readReferencedAssetIds: () => referencedAssetIds,
    });

    await harness.mount();
    let firstUpload: Promise<TaskAssetStageResult> | undefined;
    await harness.run((value) => {
      firstUpload = value.stage(imageFile("last-slot.png"));
    });
    await harness.run(async (value) => {
      await expect(value.stage(imageFile("excess.png"))).rejects.toThrow(
        `at most ${TASK_ASSET_MAX_DESCRIPTION_ASSETS}`,
      );
    });
    expect(stageImage).toHaveBeenCalledTimes(1);

    await act(async () => {
      deferred.resolve(staged);
      await firstUpload;
    });
    await harness.unmount();
  });
});
