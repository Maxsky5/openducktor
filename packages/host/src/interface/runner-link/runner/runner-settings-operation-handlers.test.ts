import { describe, expect, test } from "bun:test";
import type { RuntimeKind } from "@openducktor/contracts";
import { Effect } from "effect";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { createRunnerSettingsOperationHandlers } from "./runner-settings-operation-handlers";
import { createSessionFoldersTestDouble } from "../../../test-support/session-folders";
import { createTestWorktreeBases } from "../../../test-support/worktree-bases";

describe("runner settings operations", () => {
  test("applies the saved settings of the server, and refuses a checkout in the session folders", async () => {
    const usageRuntimes: (readonly RuntimeKind[])[] = [];
    const autoResume: boolean[] = [];
    const predictions: boolean[] = [];
    const handlers = createRunnerSettingsOperationHandlers({
      runnerSettings: {
        readValues: () =>
          Effect.succeed({
            runnerId: TEST_RUNNER_ID,
            checkouts: new Map(),
            runtimes: new Map([
              ["codex", { enabled: true, executablePath: "/bin/codex" }],
              // A runtime without an executable is not configured, so its Usage stays off.
              ["claude", { enabled: true, executablePath: " " }],
              ["opencode", { enabled: false, executablePath: "/bin/opencode" }],
            ]),
          }),
      },
      commit: {
        commitReviewed: () => Effect.die(new Error("A settings commit is not expected here.")),
      },
      worktreeBases: createTestWorktreeBases({ resolveConfiguredPath: (path) => path }),
      sessionFolders: createSessionFoldersTestDouble({
        findInside: ({ directories }) =>
          Effect.succeed(directories.filter((directory) => directory.startsWith("/folders"))),
      }),
      usageIndex: {
        setEnabledRuntimes: (runtimes) => Effect.sync(() => void usageRuntimes.push(runtimes)),
      },
      autoResume: {
        setEnabled: (enabled) => Effect.sync(() => void autoResume.push(enabled)),
      },
      composerPredictions: {
        setEnabled: (enabled) => Effect.sync(() => void predictions.push(enabled)),
      },
    });

    const apply = (input: { autoResumeAfterUsageLimits: boolean; composerPredictions?: boolean }) =>
      Effect.runPromise(
        handlers["runnerSettings.apply"](input, new AbortController().signal, undefined),
      );
    await apply({ autoResumeAfterUsageLimits: true, composerPredictions: false });
    // An older server sends no prediction setting, so the runner keeps its value.
    await apply({ autoResumeAfterUsageLimits: true });

    expect(usageRuntimes).toEqual([["codex"], ["codex"]]);
    expect(autoResume).toEqual([true, true]);
    expect(predictions).toEqual([false]);

    // A repository or a worktree folder in the session folders never reaches the runner store.
    for (const [repoPath, worktreeBasePath] of [
      ["/folders/one", null],
      ["/repo", "/folders/one"],
    ] as const) {
      const moved = handlers["runnerSettings.commitReviewed"](
        { defaults: {}, checkouts: [{ workspaceId: "repo", repoPath, worktreeBasePath }] },
        new AbortController().signal,
        undefined,
      );
      await expect(Effect.runPromise(moved)).rejects.toThrow(
        "in the session folders of OpenDucktor: /folders/one",
      );
    }
  });
});
