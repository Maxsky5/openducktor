import { describe, expect, mock, test } from "bun:test";
import { startComposer } from "./task-create-modal-state";
import { createTaskEditorDraftState, type RetainedTaskFields } from "./task-editor-drafts";

const fields = (title: string): RetainedTaskFields => ({
  composer: { ...startComposer(null, ""), title },
  baseline: startComposer(null, ""),
  workspacePick: null,
  failure: { error: { message: "Save failed", outcomeUnknown: false }, taskAssetFailure: null },
  createChoice: null,
});
const images = (assetId: string, revoke: (url: string) => void) =>
  new Map([
    [assetId, { previewUrl: `preview:${assetId}`, workspaceId: "w", revokePreviewUrl: revoke }],
  ]);

describe("task editor drafts", () => {
  test("go to the next editor of a key without a draft, with their images", async () => {
    const drafts = createTaskEditorDraftState(async () => {});
    const parked = images("a", () => {});
    await drafts.parkFailedSave("key", fields("First"), parked);

    drafts.fields.set("key", fields("Newer"));
    expect(drafts.adoptFailedSave("key")).toBeUndefined();
    drafts.fields.delete("key");

    expect(drafts.adoptFailedSave("key")?.composer.title).toBe("First");
    expect(drafts.fields.get("key")?.composer.title).toBe("First");
    expect(drafts.descriptionAssets.get("key")).toBe(parked);
    expect(drafts.adoptFailedSave("key")).toBeUndefined();
  });

  test("discard the images of an earlier failed save of the key and of the disposal", async () => {
    const discardStaged = mock(async (_workspaceId: string, _assetIds: string[]) => {});
    const revoke = mock((_url: string) => {});
    const drafts = createTaskEditorDraftState(discardStaged);
    await drafts.parkFailedSave("key", fields("First"), images("a", revoke));
    await drafts.parkFailedSave("key", fields("Second"), images("b", revoke));
    expect(discardStaged).toHaveBeenCalledWith("w", ["a"]);
    expect(revoke).toHaveBeenCalledWith("preview:a");

    await drafts.dispose();
    expect(discardStaged).toHaveBeenLastCalledWith("w", ["b"]);
    expect(drafts.adoptFailedSave("key")).toBeUndefined();
  });

  test("release every preview and discard only the images that a save does not keep", async () => {
    const discardStaged = mock(async (_workspaceId: string, _assetIds: string[]) => {});
    const revoke = mock((_url: string) => {});
    const drafts = createTaskEditorDraftState(discardStaged);
    const assets = new Map([...images("kept", revoke), ...images("dropped", revoke)]);

    await drafts.release(assets, new Set(["kept"]));

    expect(discardStaged.mock.calls).toEqual([["w", ["dropped"]]]);
    expect(revoke.mock.calls).toEqual([["preview:kept"], ["preview:dropped"]]);
  });
});
