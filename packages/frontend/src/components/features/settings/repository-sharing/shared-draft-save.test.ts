import { describe, expect, test } from "bun:test";
import type { SharedRepoSettingsSaveInput } from "@openducktor/contracts";
import { newSharedDraft, saveSharedDraft } from "./shared-draft-save";

describe("saveSharedDraft", () => {
  test("drops the blank lines of the list settings, as a local save does", async () => {
    const scope = { workspaceId: "ws", repoPath: "/repo" };
    const draft = newSharedDraft(scope, { state: "missing", revision: "absent" })!;
    const saved: SharedRepoSettingsSaveInput[] = [];
    await saveSharedDraft(
      {
        save: async (input) => {
          saved.push(input);
          return { path: "/repo/.openducktor.json", revision: "r1" };
        },
        readReview: async () => {
          throw new Error("The save did not fail, so it reads no review.");
        },
      },
      {
        ...draft,
        file: { version: 1, worktreeCopyPaths: [".env", "", " "], beforeWorktreeRemoval: [""] },
      },
    );
    expect(saved.map(({ file }) => file)).toEqual([
      { version: 1, worktreeCopyPaths: [".env"], beforeWorktreeRemoval: [] },
    ]);
  });
});
