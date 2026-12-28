import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { AgentToolData } from "@openducktor/contracts";
import {
  createAgentSessionFixture,
  createHookHarness as createSharedHookHarness,
  createWorkflowAssociationFixture,
} from "@/pages/agents/agent-studio-test-utils";
import {
  sessionMessageAt,
  sessionMessagesToArray,
} from "@openducktor/frontend-core/test-support/session-message-test-helpers";
import type { AgentChatMessage } from "@openducktor/frontend-core/types/agent-orchestrator";
import { useAgentStudioBuildWorktreeRefresh } from "./use-agent-studio-build-worktree-refresh";

const refreshWorktreeMock = mock(async (_mode?: string) => {});

type HookArgs = Parameters<typeof useAgentStudioBuildWorktreeRefresh>[0];

const createHookHarness = (initialProps: HookArgs) =>
  createSharedHookHarness(useAgentStudioBuildWorktreeRefresh, initialProps);

const toolTypeForFixture = (tool: string): import("@openducktor/core").AgentToolType => {
  if (tool === "bash") {
    return "bash";
  }
  if (tool === "read") {
    return "read";
  }
  if (tool === "grep") {
    return "search";
  }
  if (tool === "apply_patch" || tool === "write") {
    return "file_edit";
  }
  return "generic";
};

const createBuildSession = (
  overrides: Parameters<typeof createAgentSessionFixture>[0] = {},
): ReturnType<typeof createAgentSessionFixture> =>
  createAgentSessionFixture({
    externalSessionId: "build-session-1",
    sessionAssociation: createWorkflowAssociationFixture("build"),
    messages: [],
    ...overrides,
  });

const createCompletedToolSession = (tool: string, id = tool, input?: AgentToolData) => {
  const meta: Extract<NonNullable<AgentChatMessage["meta"]>, { kind: "tool" }> = {
    kind: "tool",
    partId: `part-${id}`,
    callId: `call-${id}`,
    tool,
    toolType: toolTypeForFixture(tool),
    status: "completed",
  };
  if (input) {
    meta.input = input;
  }
  return createBuildSession({
    messages: [
      {
        id,
        role: "tool",
        content: "",
        timestamp: "2026-02-22T08:10:00.000Z",
        meta,
      },
    ],
  });
};

const createSelectedView = (
  overrides: Partial<HookArgs["selectedView"]> = {},
): HookArgs["selectedView"] => ({
  role: "build",
  loadedSession: null,
  ...overrides,
});

const createBaseArgs = (
  selectedViewOverrides: Partial<HookArgs["selectedView"]> = {},
): HookArgs => ({
  selectedView: createSelectedView(selectedViewOverrides),
  refreshWorktree: refreshWorktreeMock,
});

beforeEach(() => {
  refreshWorktreeMock.mockClear();
});

describe("useAgentStudioBuildWorktreeRefresh", () => {
  test("does not refresh immediately for historical completed tool messages on session open", async () => {
    const harness = createHookHarness(createBaseArgs());

    try {
      await harness.mount();
      expect(refreshWorktreeMock).not.toHaveBeenCalled();

      await harness.update(
        createBaseArgs({
          loadedSession: createCompletedToolSession("apply_patch", "tool-1"),
        }),
      );
      expect(refreshWorktreeMock).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("refreshes worktree for newly completed refresh-worthy build tools", async () => {
    const harness = createHookHarness(
      createBaseArgs({
        loadedSession: createBuildSession(),
      }),
    );

    try {
      await harness.mount();
      expect(refreshWorktreeMock).not.toHaveBeenCalled();

      await harness.update(
        createBaseArgs({
          loadedSession: createCompletedToolSession("apply_patch", "tool-1"),
        }),
      );
      expect(refreshWorktreeMock).toHaveBeenCalledTimes(1);
      expect(refreshWorktreeMock).toHaveBeenLastCalledWith("soft");

      await harness.update(
        createBaseArgs({
          loadedSession: createCompletedToolSession("apply_patch", "tool-1"),
        }),
      );
      expect(refreshWorktreeMock).toHaveBeenCalledTimes(1);

      await harness.update(
        createBaseArgs({
          loadedSession: createBuildSession({
            messages: [
              ...sessionMessagesToArray(createCompletedToolSession("apply_patch", "tool-1")),
              ...sessionMessagesToArray(createCompletedToolSession("write", "tool-2")),
            ],
          }),
        }),
      );
      expect(refreshWorktreeMock).toHaveBeenCalledTimes(2);
      expect(refreshWorktreeMock).toHaveBeenLastCalledWith("soft");
    } finally {
      await harness.unmount();
    }
  });

  test("refreshes for a tool that completed while the panel was closed", async () => {
    const harness = createHookHarness(createBaseArgs({ loadedSession: createBuildSession() }));

    try {
      await harness.mount();
      const loadedSession = createCompletedToolSession("apply_patch", "tool-1");
      await harness.update(createBaseArgs({ role: null, loadedSession }));
      expect(refreshWorktreeMock).not.toHaveBeenCalled();

      await harness.update(createBaseArgs({ loadedSession }));
      expect(refreshWorktreeMock).toHaveBeenCalledTimes(1);
    } finally {
      await harness.unmount();
    }
  });

  test("does not refresh for historical tool completions that arrive with session history load", async () => {
    const harness = createHookHarness(
      createBaseArgs({
        loadedSession: createBuildSession({
          historyLoadState: "loading",
        }),
      }),
    );

    try {
      await harness.mount();
      expect(refreshWorktreeMock).not.toHaveBeenCalled();

      await harness.update(
        createBaseArgs({
          loadedSession: createBuildSession({
            ...createCompletedToolSession("apply_patch", "tool-1"),
            historyLoadState: "loading",
          }),
        }),
      );
      expect(refreshWorktreeMock).not.toHaveBeenCalled();

      await harness.update(
        createBaseArgs({
          loadedSession: createBuildSession({
            ...createCompletedToolSession("apply_patch", "tool-1"),
            historyLoadState: "loaded",
          }),
        }),
      );
      expect(refreshWorktreeMock).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("does not refresh historical completions when same-id session identity changes", async () => {
    const harness = createHookHarness(
      createBaseArgs({
        loadedSession: createBuildSession({
          externalSessionId: "shared-build-session",
          workingDirectory: "/repo/worktree-a",
        }),
      }),
    );

    try {
      await harness.mount();
      expect(refreshWorktreeMock).not.toHaveBeenCalled();

      await harness.update(
        createBaseArgs({
          loadedSession: createBuildSession({
            externalSessionId: "shared-build-session",
            workingDirectory: "/repo/worktree-b",
            messages: sessionMessagesToArray(createCompletedToolSession("apply_patch", "tool-1")),
          }),
        }),
      );

      expect(refreshWorktreeMock).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("ignores non-edit tools and sessions of another role", async () => {
    const harness = createHookHarness(
      createBaseArgs({
        loadedSession: createCompletedToolSession("read", "tool-1"),
      }),
    );

    try {
      await harness.mount();
      expect(refreshWorktreeMock).not.toHaveBeenCalled();

      await harness.update(
        createBaseArgs({
          loadedSession: createCompletedToolSession("grep", "tool-1b"),
        }),
      );
      expect(refreshWorktreeMock).not.toHaveBeenCalled();

      await harness.update(
        createBaseArgs({
          role: "spec",
          loadedSession: createCompletedToolSession("apply_patch", "tool-2"),
        }),
      );
      expect(refreshWorktreeMock).not.toHaveBeenCalled();
    } finally {
      await harness.unmount();
    }
  });

  test("refreshes once when newly completed tools include refresh-worthy shell commands", async () => {
    const harness = createHookHarness(
      createBaseArgs({
        loadedSession: createBuildSession(),
      }),
    );

    try {
      await harness.mount();
      expect(refreshWorktreeMock).not.toHaveBeenCalled();

      await harness.update(
        createBaseArgs({
          loadedSession: createBuildSession({
            messages: [
              ...sessionMessagesToArray(
                createCompletedToolSession("bash", "tool-1", {
                  command: "pwd",
                }),
              ),
              ...sessionMessagesToArray(
                createCompletedToolSession("bash", "tool-2", {
                  command: "git status",
                }),
              ),
            ],
          }),
        }),
      );
      expect(refreshWorktreeMock).toHaveBeenCalledTimes(1);
      expect(refreshWorktreeMock).toHaveBeenLastCalledWith("soft");
    } finally {
      await harness.unmount();
    }
  });

  test("refreshes when a same-id tool row transitions to completed", async () => {
    const baseCompletedMessage = sessionMessageAt(
      createCompletedToolSession("apply_patch", "tool-transition"),
      0,
    );
    if (baseCompletedMessage === undefined || baseCompletedMessage.meta?.kind !== "tool") {
      throw new Error("Expected completed tool message fixture");
    }

    const pendingToolMessage = {
      ...baseCompletedMessage,
      meta: {
        ...baseCompletedMessage.meta,
        status: "running" as const,
      },
    };
    const baseArgs = createBaseArgs({
      loadedSession: createBuildSession({
        messages: [pendingToolMessage],
      }),
    });
    const harness = createHookHarness(baseArgs);

    try {
      await harness.mount();
      expect(refreshWorktreeMock).not.toHaveBeenCalled();

      await harness.update({
        ...baseArgs,
        selectedView: createSelectedView({
          ...baseArgs.selectedView,
          loadedSession: createBuildSession({
            messages: [baseCompletedMessage],
          }),
        }),
      });

      expect(refreshWorktreeMock).toHaveBeenCalledTimes(1);
      expect(refreshWorktreeMock).toHaveBeenLastCalledWith("soft");
    } finally {
      await harness.unmount();
    }
  });
});
