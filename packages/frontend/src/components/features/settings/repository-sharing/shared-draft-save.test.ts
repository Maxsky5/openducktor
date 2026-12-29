import { RemoteConnectionError } from "@openducktor/host-client/remote";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { describe, expect, test } from "bun:test";
import type { SharedRepoSettingsSaveInput } from "@openducktor/contracts";
import { newSharedDraft, saveSharedDraft } from "./shared-draft-save";

describe("saveSharedDraft", () => {
  test("never repeats a file save after losing the runner reply", async () => {
    const draft = newSharedDraft(
      { runnerId: TEST_RUNNER_ID, workspaceId: "ws" },
      { state: "missing", revision: "absent" },
    )!;
    const lost = new RemoteConnectionError({
      code: "outcome_unknown",
      message: "Reply lost.",
      nextAction: "Check the repository.",
    });
    let writes = 0;
    await expect(
      saveSharedDraft(
        {
          save: async () => {
            writes++;
            throw lost;
          },
          readReview: async () => {
            throw new Error("Do not rebase an uncertain save.");
          },
        },
        draft,
      ),
    ).rejects.toBe(lost);
    expect(writes).toBe(1);
  });

  test("drops the blank lines of the list settings, as a local save does", async () => {
    const scope = { runnerId: TEST_RUNNER_ID, workspaceId: "ws" };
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
