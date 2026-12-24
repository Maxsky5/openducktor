import { describe, expect, test } from "bun:test";
import { createHookHarness as createCoreHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { useAgentStudioGitActionErrors } from "./use-agent-studio-git-action-errors";

const createHookHarness = () =>
  createCoreHookHarness(() => useAgentStudioGitActionErrors("/repo"), undefined);

describe("useAgentStudioGitActionErrors", () => {
  test("keeps error buckets isolated, clears them together, and remains writable after clear", async () => {
    const harness = createHookHarness();

    await harness.mount();

    await harness.run((state) => {
      state.setActionError("commit", "commit failed");
      state.setActionError("push", "push failed");
    });

    expect(harness.getLatest()).toMatchObject({
      commitError: "commit failed",
      pushError: "push failed",
      rebaseError: null,
      changeError: null,
    });

    await harness.run((state) => {
      state.setActionError("rebase", "rebase failed");
      state.setActionError("change", "change failed");
    });

    expect(harness.getLatest()).toMatchObject({
      commitError: "commit failed",
      pushError: "push failed",
      rebaseError: "rebase failed",
      changeError: "change failed",
    });

    await harness.run((state) => {
      state.clearActionErrors();
    });

    expect(harness.getLatest()).toMatchObject({
      commitError: null,
      pushError: null,
      rebaseError: null,
      changeError: null,
    });

    await harness.run((state) => {
      state.setActionError("push", "push failed again");
    });

    expect(harness.getLatest()).toMatchObject({
      commitError: null,
      pushError: "push failed again",
      rebaseError: null,
      changeError: null,
    });

    await harness.unmount();
  });

  test("dismisses one failure and shows an equal failure that follows", async () => {
    const harness = createHookHarness();
    await harness.mount();
    // An abort of a conflict sets its failure without clearing the earlier one.
    await harness.run((state) => {
      state.setActionError("rebase", "Could not abort.");
      state.setActionError("push", "Push failed.");
    });

    await harness.run((state) => state.setActionError("rebase", null));
    expect(harness.getLatest()).toMatchObject({ rebaseError: null, pushError: "Push failed." });

    await harness.run((state) => state.setActionError("rebase", "Could not abort."));
    expect(harness.getLatest().rebaseError).toBe("Could not abort.");
    await harness.unmount();
  });
});
