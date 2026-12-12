import { describe, expect, test } from "bun:test";
import type { RuntimeKind } from "@openducktor/contracts";
import { Effect } from "effect";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { createRunnerSettingsOperationHandlers } from "./runner-settings-operation-handlers";
import { createTestWorktreeBases } from "../../../test-support/worktree-bases";

describe("runner settings operations", () => {
  test("applies the saved settings with the runtime machine settings of the runner store", async () => {
    const usageRuntimes: (readonly RuntimeKind[])[] = [];
    const autoResume: boolean[] = [];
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
      worktreeBases: createTestWorktreeBases(),
      usageIndex: {
        setEnabledRuntimes: (runtimes) => Effect.sync(() => void usageRuntimes.push(runtimes)),
      },
      autoResume: {
        setEnabled: (enabled) => Effect.sync(() => void autoResume.push(enabled)),
      },
    });

    await Effect.runPromise(
      handlers["runnerSettings.apply"](
        { autoResumeAfterUsageLimits: true },
        new AbortController().signal,
        undefined,
      ),
    );

    expect(usageRuntimes).toEqual([["codex"]]);
    expect(autoResume).toEqual([true]);
  });
});
