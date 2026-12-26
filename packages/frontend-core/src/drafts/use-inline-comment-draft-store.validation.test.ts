import { afterEach, expect, test } from "bun:test";
import { createMemoryClientStorage } from "../platform/client-storage";
import { inlineCommentDraftCodec } from "./inline-comment-draft-storage";
import {
  createInlineCommentDraftStore,
  type InlineCommentDraftStoreApi,
  toInlineCommentDraftOwnerKey,
} from "./inline-comment-draft-store";
import type { InlineCommentOwner } from "./inline-comment-owner";

const createdStores: InlineCommentDraftStoreApi[] = [];

afterEach(() => {
  for (const store of createdStores.splice(0)) {
    store.dispose();
  }
});

for (const owner of [
  { kind: "task", workspaceId: "workspace-1", taskId: "same-id" },
  { kind: "workspace_session", workspaceId: "workspace-1", sessionId: "same-id" },
] satisfies InlineCommentOwner[]) {
  test.each(["accepted", "rejected"] as const)(
    `${owner.kind} drops missing drafts when Send returns %s and keeps later drafts`,
    async (outcome) => {
      const values = new Map<string, string>();
      const storage = {
        get length() {
          return values.size;
        },
        key: (index: number) => Array.from(values.keys())[index] ?? null,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => {
          values.set(key, value);
        },
        removeItem: (key: string) => {
          values.delete(key);
        },
      };
      const ownerKey = toInlineCommentDraftOwnerKey(owner);
      const otherOwnerKey = toInlineCommentDraftOwnerKey({ ...owner, workspaceId: "workspace-2" });
      if (ownerKey === null || otherOwnerKey === null) throw new Error("Expected comment owners.");
      const createDrafts = () => {
        const drafts = createInlineCommentDraftStore({ storage, scheduleTask: () => () => {} });
        createdStores.push(drafts);
        return drafts;
      };
      let drafts = createDrafts();
      const add = (key: string, filePath: string) =>
        drafts.getState().addDraft(key, {
          filePath,
          diffScope: "uncommitted",
          startLine: 1,
          endLine: 1,
          side: "new",
          text: filePath,
          codeContext: [],
        });
      const missingId = add(ownerKey, "src/missing.ts");
      const validId = add(ownerKey, "src/present.ts");
      add(otherOwnerKey, "src/missing.ts");
      drafts.getState().flush();
      drafts.dispose();
      // Each store numbers its drafts from 1 within the current millisecond. Restore the saved
      // drafts in a later millisecond, as a reopened app does, so new ids differ from saved ids.
      await Bun.sleep(2);
      drafts = createDrafts();
      const store = drafts.getState();
      store.hydrate(ownerKey);
      store.hydrate(otherOwnerKey);
      const submissionId = store.beginSubmittingDrafts(ownerKey, store.getPendingDrafts(ownerKey));
      if (submissionId === null) throw new Error("Expected a submitting batch.");

      store.dropDraftsForMissingFiles(ownerKey, "uncommitted", new Set(["src/present.ts"]));
      expect(drafts.getState().draftsByOwner[ownerKey]).toEqual([
        expect.objectContaining({ id: missingId, status: "submitting", submissionId }),
        expect.objectContaining({ id: validId, status: "submitting", submissionId }),
      ]);
      expect(() => store.removeDraft(ownerKey, missingId)).toThrow("while it is being sent");
      const laterId = add(ownerKey, "src/missing.ts");
      store.updateDraft(ownerKey, laterId, "Newer edit");
      store.dropDraftsForMissingFiles(ownerKey, "uncommitted", new Set());

      const settle =
        outcome === "accepted" ? store.completeSubmittingDrafts : store.restoreSubmittingDrafts;
      settle(submissionId);
      settle(submissionId);
      expect(store.getPendingDrafts(ownerKey).map((draft) => draft.id)).toEqual(
        outcome === "accepted" ? [laterId] : [laterId, validId],
      );
      expect(store.getPendingDrafts(ownerKey).find((draft) => draft.id === laterId)?.text).toBe(
        "Newer edit",
      );
      expect(store.getPendingDrafts(otherOwnerKey).map((draft) => draft.filePath)).toEqual([
        "src/missing.ts",
      ]);
      const saved = inlineCommentDraftCodec.read({ storage, ownerKey });
      if (saved.status !== "restored") throw new Error("Expected saved remaining drafts.");
      expect(saved.items.map((draft) => draft.id)).toEqual(
        outcome === "accepted" ? [laterId] : [validId, laterId],
      );
    },
  );
}

const DRAFT_OWNER = "openducktor:git-diff-comments:workspace-session:v1:workspace-1:draft-1";
const comment = (filePath: string, workingDirectory?: string) => ({
  filePath,
  diffScope: "uncommitted" as const,
  startLine: 1,
  endLine: 1,
  side: "new" as const,
  text: filePath,
  codeContext: [],
  ...(workingDirectory !== undefined && { workingDirectory }),
});
const openDrafts = (storage = createMemoryClientStorage()) => {
  const drafts = createInlineCommentDraftStore({ storage, scheduleTask: () => () => {} });
  createdStores.push(drafts);
  return { storage, drafts, state: drafts.getState() };
};

test("a diff removes only the comments of its own folder", () => {
  const { state } = openDrafts();
  state.addDraft(DRAFT_OWNER, comment("gone.ts", "/repo"));
  state.addDraft(DRAFT_OWNER, comment("gone.ts", "/worktree"));
  state.addDraft(DRAFT_OWNER, comment("kept.ts", "/repo"));

  state.dropDraftsForMissingFiles(DRAFT_OWNER, "uncommitted", new Set(["kept.ts"]), "/repo");

  const left = () =>
    state.getPendingDrafts(DRAFT_OWNER).map((item) => [item.filePath, item.workingDirectory]);
  expect(left()).toEqual([
    ["gone.ts", "/worktree"],
    ["kept.ts", "/repo"],
  ]);

  // Each folder has its own first diff.
  state.dropDraftsForMissingFiles(DRAFT_OWNER, "uncommitted", new Set(), "/worktree");
  expect(left()).toEqual([["kept.ts", "/repo"]]);
});

test("a saved comment keeps its folder, and a removed owner leaves no saved comment", () => {
  const first = openDrafts();
  first.state.addDraft(DRAFT_OWNER, comment("src/a.ts", "/repo"));
  first.state.flush();

  const second = openDrafts(first.storage);
  second.state.hydrate(DRAFT_OWNER);
  expect(second.state.getPendingDrafts(DRAFT_OWNER)).toMatchObject([
    { filePath: "src/a.ts", workingDirectory: "/repo" },
  ]);

  second.state.removeOwner(DRAFT_OWNER);
  expect(second.state.getPendingDrafts(DRAFT_OWNER)).toEqual([]);
  expect(first.storage.getItem(DRAFT_OWNER)).toBeNull();
});
