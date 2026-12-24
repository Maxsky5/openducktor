import type { SetGitActionError } from "./use-agent-studio-git-action-errors";
import { testRunnerWorkspace } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createAgentMessageSendReceipt } from "@openducktor/frontend-core/test-support/agent-message-send-fixture";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { GitConflict } from "@openducktor/frontend-core/git/contracts";
import type { ClientConnection } from "@openducktor/frontend-core/connection/client-connection";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { createHookHarness as createSharedHookHarness } from "./agent-studio-test-utils";

const actualSonnerModule = await import("sonner");

type RestorableSpy = { mockRestore(): void };
let testSpies: RestorableSpy[] = [];

const gitAbortConflictMock = mock(async () => ({ output: "aborted" }));
const toastSuccessMock = mock(() => "toast-success");
const toastErrorMock = mock(() => "toast-error");

type UseAgentStudioGitConflictControllerHook =
  (typeof import("./use-agent-studio-git-conflict-controller"))["useAgentStudioGitConflictController"];

let useAgentStudioGitConflictController: UseAgentStudioGitConflictControllerHook;
let connection: ClientConnection;

type HookArgs = Parameters<UseAgentStudioGitConflictControllerHook>[0];

const createHookHarness = (
  useHook: UseAgentStudioGitConflictControllerHook,
  initialProps: HookArgs,
) => createSharedHookHarness(useHook, initialProps, { connection });

const CHECKOUT = testRunnerWorkspace();

const createBaseArgs = (overrides: Partial<HookArgs> = {}): HookArgs => {
  const workingDir = overrides.workingDir ?? null;
  return {
    conflictRecipientLabel: "Builder",
    isCurrentContext: () => true,
    directoryKey: JSON.stringify([CHECKOUT.runnerId, CHECKOUT.workspaceId, workingDir]),
    checkout: CHECKOUT,
    workingDir,
    branch: "feature/task-10",
    detectedConflictedFiles: [],
    worktreeStatusSnapshotKey: null,
    refreshDiffData: async () => {},
    clearActionErrors: () => {},
    setActionError: () => {},
    ...overrides,
  };
};

const createConflict = (overrides: Partial<GitConflict> = {}): GitConflict => ({
  operation: "rebase" as const,
  currentBranch: "feature/task-10",
  targetBranch: "origin/main",
  conflictedFiles: ["src/main.ts"],
  output: "CONFLICT (content): Merge conflict in src/main.ts",
  workingDir: "/tmp/worktree/task-10",
  ...overrides,
});

beforeEach(async () => {
  connection = createTestClientConnection({ client: { gitAbortConflict: gitAbortConflictMock } });
  testSpies = [
    spyOn(actualSonnerModule.toast, "success").mockImplementation(toastSuccessMock),
    spyOn(actualSonnerModule.toast, "error").mockImplementation(toastErrorMock),
  ];
  ({ useAgentStudioGitConflictController } =
    await import("./use-agent-studio-git-conflict-controller"));
});

afterEach(async () => {
  for (const testSpy of testSpies) testSpy.mockRestore();
  testSpies = [];
  await connection.dispose();
});

beforeEach(() => {
  gitAbortConflictMock.mockClear();
  toastSuccessMock.mockClear();
  toastErrorMock.mockClear();
  gitAbortConflictMock.mockImplementation(async () => ({ output: "aborted" }));
});

describe("useAgentStudioGitConflictController", () => {
  test("keeps pull command facts when the next status read reports a generic rebase", async () => {
    const original = createConflict({ operation: "pull_rebase" });
    const harness = createHookHarness(
      useAgentStudioGitConflictController,
      createBaseArgs({
        workingDir: original.workingDir,
        worktreeStatusSnapshotKey: "before",
      }),
    );
    try {
      await harness.mount();
      await harness.run((state) => state.captureFreshConflict(original));
      await harness.update(
        createBaseArgs({
          workingDir: original.workingDir,
          worktreeStatusSnapshotKey: "after",
          detectedConflict: createConflict({
            currentBranch: null,
            targetBranch: "",
            output: "git status",
            conflictedFiles: ["src/next.ts"],
          }),
        }),
      );
      expect(harness.getLatest().activeGitConflict).toEqual({
        ...original,
        conflictedFiles: ["src/next.ts"],
      });
    } finally {
      await harness.unmount();
    }
  });
  test.each(["assistanceContextKey", "contextKey"] as const)(
    "reserves assistance synchronously and cancels a request after switching %s away and back",
    async (contextKey) => {
      const prepared = Promise.withResolvers<void>();
      let submissions = 0;
      const onResolveGitConflict: NonNullable<HookArgs["onResolveGitConflict"]> = async (
        _conflict,
        assertCurrent,
      ) => {
        await prepared.promise;
        assertCurrent?.();
        submissions += 1;
        return createAgentMessageSendReceipt();
      };
      const original = createBaseArgs({
        workingDir: "/tmp/worktree/task-10",
        detectedConflict: createConflict(),
        assistanceContextKey: "chat-one",
        contextKey: "comparison-one",
        onResolveGitConflict,
      });
      const harness = createHookHarness(useAgentStudioGitConflictController, original);
      try {
        await harness.mount();
        let pending!: Promise<void>;
        await harness.run((state) => {
          pending = state.askBuilderToResolveGitConflict();
          void state.askBuilderToResolveGitConflict();
          void state.abortGitConflict();
        });
        await harness.update({ ...original, [contextKey]: "other" });
        await harness.update(original);
        await harness.run(async () => {
          prepared.resolve();
          await pending;
        });
        expect(submissions).toBe(0);
        expect(gitAbortConflictMock).not.toHaveBeenCalled();
        expect(toastSuccessMock).not.toHaveBeenCalled();
        expect(toastErrorMock).not.toHaveBeenCalled();
        expect(harness.getLatest().activeGitConflict).toEqual(createConflict());
      } finally {
        prepared.resolve();
        await harness.unmount();
      }
    },
  );
  test("hydrates persisted conflicts without auto-opening the modal", async () => {
    const harness = createHookHarness(
      useAgentStudioGitConflictController,
      createBaseArgs({
        detectedConflictedFiles: ["AGENTS.md"],
        workingDir: "/tmp/worktree/task-10",
      }),
    );

    try {
      await harness.mount();

      expect(harness.getLatest().activeGitConflict).toEqual({
        operation: null,
        currentBranch: "feature/task-10",
        targetBranch: "",
        conflictedFiles: ["AGENTS.md"],
        output:
          "Git could not identify the operation. Resolve the conflicting files in your repository before continuing.",
        workingDir: "/tmp/worktree/task-10",
      });
      expect(harness.getLatest().gitConflictAutoOpenNonce).toBe(0);
      expect(harness.getLatest().gitConflictCloseNonce).toBe(0);
      expect(harness.getLatest().isGitActionsLocked).toBe(true);
      expect(harness.getLatest().showLockReasonBanner).toBe(true);
    } finally {
      await harness.unmount();
    }
  });

  test("captures fresh conflicts and emits an auto-open nonce", async () => {
    const harness = createHookHarness(
      useAgentStudioGitConflictController,
      createBaseArgs({
        worktreeStatusSnapshotKey: "1:aaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbb",
      }),
    );

    try {
      await harness.mount();

      await harness.run((state) => {
        state.captureFreshConflict(createConflict());
      });

      expect(harness.getLatest().activeGitConflict).toEqual(createConflict());
      expect(harness.getLatest().gitConflictAutoOpenNonce).toBe(1);
      expect(harness.getLatest().gitConflictCloseNonce).toBe(0);
    } finally {
      await harness.unmount();
    }
  });

  test("closes a local conflict after a newer clean snapshot arrives", async () => {
    const harness = createHookHarness(
      useAgentStudioGitConflictController,
      createBaseArgs({
        workingDir: "/tmp/worktree/task-10",
        worktreeStatusSnapshotKey: "1:aaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbb",
      }),
    );

    try {
      await harness.mount();

      await harness.run((state) => {
        state.captureFreshConflict(createConflict({ conflictedFiles: ["AGENTS.md"] }));
      });

      await harness.update(
        createBaseArgs({
          workingDir: "/tmp/worktree/task-10",
          detectedConflictedFiles: [],
          worktreeStatusSnapshotKey: "1:cccccccccccccccc:dddddddddddddddd",
        }),
      );

      await harness.waitFor((state) => state.activeGitConflict === null);
      expect(harness.getLatest().gitConflictCloseNonce).toBe(1);
      expect(harness.getLatest().isGitActionsLocked).toBe(false);
    } finally {
      await harness.unmount();
    }
  });

  test("shows a local conflict only in the worktree where it happened", async () => {
    const firstTaskArgs = createBaseArgs({
      workingDir: "/tmp/worktree/task-10",
      worktreeStatusSnapshotKey: "1:aaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbb",
    });
    const harness = createHookHarness(useAgentStudioGitConflictController, firstTaskArgs);

    try {
      await harness.mount();
      await harness.run((state) => {
        state.captureFreshConflict(createConflict());
      });

      // The clean snapshot of another task must not clear the conflict of the first task.
      await harness.update(
        createBaseArgs({
          branch: "feature/task-11",
          workingDir: "/tmp/worktree/task-11",
          worktreeStatusSnapshotKey: "1:cccccccccccccccc:dddddddddddddddd",
        }),
      );
      expect(harness.getLatest().activeGitConflict).toBeNull();
      expect(harness.getLatest().isGitActionsLocked).toBe(false);
      expect(harness.getLatest().gitConflictCloseNonce).toBe(0);

      await harness.update(firstTaskArgs);
      expect(harness.getLatest().activeGitConflict).toEqual(createConflict());
      expect(harness.getLatest().isGitActionsLocked).toBe(true);
    } finally {
      await harness.unmount();
    }
  });

  test("keeps local conflicted file ordering when a newer snapshot reports the same files", async () => {
    const harness = createHookHarness(
      useAgentStudioGitConflictController,
      createBaseArgs({
        worktreeStatusSnapshotKey: "1:aaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbb",
      }),
    );

    try {
      await harness.mount();

      await harness.run((state) => {
        state.captureFreshConflict(createConflict({ conflictedFiles: ["src/a.ts", "src/b.ts"] }));
      });

      await harness.update(
        createBaseArgs({
          detectedConflictedFiles: ["src/b.ts", "src/a.ts"],
          worktreeStatusSnapshotKey: "1:cccccccccccccccc:dddddddddddddddd",
        }),
      );

      expect(harness.getLatest().activeGitConflict?.conflictedFiles).toEqual([
        "src/a.ts",
        "src/b.ts",
      ]);
      expect(harness.getLatest().gitConflictCloseNonce).toBe(0);
    } finally {
      await harness.unmount();
    }
  });

  test("replaces placeholder conflict metadata when a hydrated conflict arrives with the same files", async () => {
    const harness = createHookHarness(
      useAgentStudioGitConflictController,
      createBaseArgs({
        detectedConflictedFiles: ["AGENTS.md"],
        workingDir: "/tmp/worktree/task-10",
        worktreeStatusSnapshotKey: "1:aaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbb",
      }),
    );

    try {
      await harness.mount();

      await harness.update(
        createBaseArgs({
          branch: null,
          detectedConflict: createConflict({
            currentBranch: null,
            conflictedFiles: ["AGENTS.md"],
            output: "interactive rebase in progress; onto main",
          }),
          detectedConflictedFiles: ["AGENTS.md"],
          workingDir: "/tmp/worktree/task-10",
          worktreeStatusSnapshotKey: "1:cccccccccccccccc:dddddddddddddddd",
        }),
      );

      expect(harness.getLatest().activeGitConflict).toEqual(
        createConflict({
          currentBranch: null,
          conflictedFiles: ["AGENTS.md"],
          output: "interactive rebase in progress; onto main",
        }),
      );
    } finally {
      await harness.unmount();
    }
  });

  test("aborts a local conflict only from the worktree where it happened", async () => {
    const refreshDiffData = mock(async () => {});
    const abortDeferred = Promise.withResolvers<{ output: string }>();
    gitAbortConflictMock.mockImplementationOnce(async () => abortDeferred.promise);
    const firstTaskArgs = createBaseArgs({
      refreshDiffData,
      workingDir: "/tmp/worktree/task-10",
    });
    const harness = createHookHarness(useAgentStudioGitConflictController, firstTaskArgs);

    try {
      await harness.mount();

      await harness.run((state) => {
        state.captureFreshConflict(createConflict());
      });

      await harness.update(
        createBaseArgs({
          refreshDiffData,
          workingDir: "/tmp/worktree/other",
        }),
      );
      await harness.run((state) => {
        void state.abortGitConflict();
      });
      expect(gitAbortConflictMock).not.toHaveBeenCalled();

      await harness.update(firstTaskArgs);
      await harness.run((state) => {
        void state.abortGitConflict();
      });

      await harness.waitFor(
        (state) => state.isHandlingGitConflict && state.gitConflictAction === "abort",
      );

      abortDeferred.resolve({ output: "aborted" });

      await harness.waitFor((state) => !state.isHandlingGitConflict);
      expect(gitAbortConflictMock).toHaveBeenCalledWith(
        CHECKOUT,
        "rebase",
        "/tmp/worktree/task-10",
      );
      expect(refreshDiffData).toHaveBeenCalledTimes(1);
      expect(harness.getLatest().gitConflictCloseNonce).toBe(1);
      expect(toastSuccessMock).toHaveBeenCalledWith("Rebase aborted");
    } finally {
      abortDeferred.resolve({ output: "aborted" });
      await harness.unmount();
    }
  });

  test("clears errors and keeps the conflict open when Builder accepts the handoff", async () => {
    const clearActionErrors = mock(() => {});
    const onResolveGitConflict = mock(async () => createAgentMessageSendReceipt());
    const harness = createHookHarness(
      useAgentStudioGitConflictController,
      createBaseArgs({
        clearActionErrors,
        detectedConflict: createConflict({ conflictedFiles: ["AGENTS.md"] }),
        detectedConflictedFiles: ["AGENTS.md"],
        onResolveGitConflict,
        workingDir: "/tmp/worktree/task-10",
      }),
    );

    try {
      await harness.mount();

      await harness.run(async (state) => {
        await state.askBuilderToResolveGitConflict();
      });

      expect(onResolveGitConflict).toHaveBeenCalledWith(
        createConflict({ conflictedFiles: ["AGENTS.md"] }),
        expect.any(Function),
      );
      expect(clearActionErrors).toHaveBeenCalledTimes(1);
      expect(harness.getLatest().gitConflictAction).toBeNull();
      expect(harness.getLatest().isHandlingGitConflict).toBe(false);
      expect(harness.getLatest().activeGitConflict).not.toBeNull();
      expect(toastSuccessMock).toHaveBeenCalledWith("Conflict request sent to Builder");
      expect(toastErrorMock).toHaveBeenCalledTimes(0);
    } finally {
      await harness.unmount();
    }
  });

  test("reports a handoff that waits in the message queue while Builder works", async () => {
    const receipt = createAgentMessageSendReceipt();
    const onResolveGitConflict = mock(async () => ({
      outcome: "queued" as const,
      recipient: receipt.recipient,
    }));
    const harness = createHookHarness(
      useAgentStudioGitConflictController,
      createBaseArgs({
        detectedConflict: createConflict({ conflictedFiles: ["AGENTS.md"] }),
        detectedConflictedFiles: ["AGENTS.md"],
        onResolveGitConflict,
        workingDir: "/tmp/worktree/task-10",
      }),
    );

    try {
      await harness.mount();
      await harness.run(async (state) => {
        await state.askBuilderToResolveGitConflict();
      });

      expect(toastSuccessMock).toHaveBeenCalledWith("Conflict request queued for Builder");
      expect(toastErrorMock).toHaveBeenCalledTimes(0);
    } finally {
      await harness.unmount();
    }
  });

  test("silently resets ask-builder state when Builder declines the handoff", async () => {
    const clearActionErrors = mock(() => {});
    const onResolveGitConflict = mock(async () => false as const);
    const harness = createHookHarness(
      useAgentStudioGitConflictController,
      createBaseArgs({
        clearActionErrors,
        detectedConflict: createConflict({ conflictedFiles: ["AGENTS.md"] }),
        detectedConflictedFiles: ["AGENTS.md"],
        onResolveGitConflict,
      }),
    );

    try {
      await harness.mount();

      await harness.run(async (state) => {
        await state.askBuilderToResolveGitConflict();
      });

      expect(clearActionErrors).toHaveBeenCalledTimes(0);
      expect(harness.getLatest().gitConflictAction).toBeNull();
      expect(harness.getLatest().isHandlingGitConflict).toBe(false);
      expect(harness.getLatest().activeGitConflict).not.toBeNull();
      expect(toastSuccessMock).toHaveBeenCalledTimes(0);
      expect(toastErrorMock).toHaveBeenCalledTimes(0);
    } finally {
      await harness.unmount();
    }
  });

  test("reports ask-builder failures and resets the transient action state", async () => {
    const setActionError = mock<SetGitActionError>(() => {});
    const onResolveGitConflict = mock(async () => {
      throw new Error("Builder is offline");
    });
    const harness = createHookHarness(
      useAgentStudioGitConflictController,
      createBaseArgs({
        detectedConflict: createConflict({ conflictedFiles: ["AGENTS.md"] }),
        detectedConflictedFiles: ["AGENTS.md"],
        workingDir: "/tmp/worktree/task-10",
        onResolveGitConflict,
        setActionError,
      }),
    );

    try {
      await harness.mount();

      await harness.run(async (state) => {
        await state.askBuilderToResolveGitConflict();
      });

      expect(setActionError).toHaveBeenCalledWith("rebase", "Builder is offline");
      expect(harness.getLatest().gitConflictAction).toBeNull();
      expect(harness.getLatest().isHandlingGitConflict).toBe(false);
      expect(toastErrorMock).toHaveBeenCalledWith("Failed to contact Builder", {
        description: "Builder is offline",
      });
    } finally {
      await harness.unmount();
    }
  });
});
