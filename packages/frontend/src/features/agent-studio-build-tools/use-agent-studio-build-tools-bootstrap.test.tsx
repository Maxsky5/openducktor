import { describe, expect, test } from "bun:test";
import { toAgentSessionIdentity } from "@openducktor/frontend-core/lib/agent-session-identity";
import {
  createAgentSessionFixture,
  createHookHarness as createSharedHookHarness,
  createSelectedSession,
} from "@/pages/agents/agent-studio-test-utils";
import { useAgentStudioBuildToolsBootstrap } from "./use-agent-studio-build-tools-bootstrap";

type HookArgs = Parameters<typeof useAgentStudioBuildToolsBootstrap>[0];

const createHookHarness = (initialProps: HookArgs) =>
  createSharedHookHarness(useAgentStudioBuildToolsBootstrap, initialProps);

const createSelectedView = (
  overrides: Partial<HookArgs["selectedView"]> = {},
): HookArgs["selectedView"] => ({
  role: "build",
  taskId: "task-1",
  selectedTask: null,
  selectedSession: createSelectedSession(),
  ...overrides,
});

const createBaseArgs = (overrides: Partial<HookArgs> = {}): HookArgs => ({
  workspaceRepoPath: "/repo",
  selectedView: createSelectedView(),
  isGitTabActive: true,
  ...overrides,
});

describe("useAgentStudioBuildToolsBootstrap", () => {
  test("keeps build-tools context from the selected session identity before summaries load", async () => {
    const selectedSessionIdentity = toAgentSessionIdentity(
      createAgentSessionFixture({
        sessionAssociation: {
          kind: "workflow",
          workspaceId: "workspace-1",
          taskId: "task-1",
          role: "build",
        },
        workingDirectory: "/repo/worktree",
      }),
    );
    const harness = createHookHarness(
      createBaseArgs({
        selectedView: createSelectedView({
          selectedSession: createSelectedSession({ identity: selectedSessionIdentity }),
        }),
      }),
    );

    try {
      await harness.mount();

      expect(harness.getLatest()).toEqual({
        isEnabled: true,
        repoPath: "/repo",
        sessionWorkingDirectory: "/repo/worktree",
        shouldEnableScheduledRefresh: true,
      });
    } finally {
      await harness.unmount();
    }
  });
});
