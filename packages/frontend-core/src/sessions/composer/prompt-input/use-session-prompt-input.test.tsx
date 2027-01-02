import "../../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import type { AgentRuntimeCatalog } from "@openducktor/core";
import type { RuntimeCatalogRef } from "../../../queries/runtime-catalog";
import {
  createRuntimeDefinitionsContextValue,
  createRuntimeHookHarness,
} from "../../../test-support/runtime-hook-harness";
import { createRuntimeCatalogFixture } from "../../../test-support/shared-test-fixtures";
import { agentRuntimeLoadCatalogInputSchema } from "@openducktor/contracts";
import { UNUSED_NO_PROJECT_WORKSPACE } from "../../../workspaces/workspace-functions";
import { workspaceAccessRef } from "../../../workspaces/workspace-runner";
import { useSessionPromptInput } from "./use-session-prompt-input";
import { TEST_RUNNER_ID, testWorkspaceCheckout } from "../../../test-support/runner-fixture";

const catalog: AgentRuntimeCatalog = createRuntimeCatalogFixture({
  skills: {
    skills: [
      {
        id: "skill-1",
        name: "review",
        path: "/repo/.skills/review",
        description: "Review a branch",
      },
    ],
  },
});

const sessionIdentity = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "external-1",
  runtimeKind: "opencode" as const,
  workingDirectory: "/repo/.worktrees/chat",
};

describe("useSessionPromptInput", () => {
  test("reads the catalog of the session runtime in the session directory", async () => {
    const loadRepoRuntimeCatalog = mock(async (_ref: RuntimeCatalogRef) => catalog);
    const harness = createRuntimeHookHarness(
      useSessionPromptInput,
      {
        checkout: testWorkspaceCheckout("/repo"),
        runtimeKind: "opencode",
        workingDirectory: "/repo/.worktrees/chat",
        identity: sessionIdentity,
        runtimeReadinessState: "ready",
        reusablePrompts: [],
      },
      {
        runtimeDefinitionsContext: createRuntimeDefinitionsContextValue({ loadRepoRuntimeCatalog }),
      },
    );
    try {
      await harness.mount();
      await harness.waitFor((state) => state.skills.skills.length > 0);

      expect(harness.getLatest().support.supportsSkillReferences).toBe(true);
      expect(loadRepoRuntimeCatalog).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo/.worktrees/chat",
      });
    } finally {
      await harness.unmount();
    }
  });

  test("a No project draft reads its catalog without a folder and has no file mentions", async () => {
    const loadRepoRuntimeCatalog = mock(async (_ref: RuntimeCatalogRef) => catalog);
    const harness = createRuntimeHookHarness(
      useSessionPromptInput,
      {
        checkout: workspaceAccessRef(UNUSED_NO_PROJECT_WORKSPACE, TEST_RUNNER_ID),
        runtimeKind: "opencode",
        workingDirectory: null,
        identity: null,
        runtimeReadinessState: "ready",
        reusablePrompts: [],
      },
      {
        runtimeDefinitionsContext: createRuntimeDefinitionsContextValue({ loadRepoRuntimeCatalog }),
      },
    );
    try {
      await harness.mount();
      await harness.waitFor((state) => state.skills.skills.length > 0);
      const [ref] = loadRepoRuntimeCatalog.mock.calls[0]!;
      expect(agentRuntimeLoadCatalogInputSchema.parse(ref)).toEqual({
        runnerId: TEST_RUNNER_ID,
        workspaceId: UNUSED_NO_PROJECT_WORKSPACE.workspaceId,
        runtimeKind: "opencode",
      });
      const { support, fileMentionsUnavailableReason, searchFiles } = harness.getLatest();
      expect(support.supportsFileSearch).toBe(false);
      expect(fileMentionsUnavailableReason).toBe(
        "File mentions are available after the first message.",
      );
      expect(await searchFiles("read")).toEqual([]);
    } finally {
      await harness.unmount();
    }
  });

  test("reads nothing while the runtime is not ready", async () => {
    const loadRepoRuntimeCatalog = mock(async (_ref: RuntimeCatalogRef) => catalog);
    const harness = createRuntimeHookHarness(
      useSessionPromptInput,
      {
        checkout: testWorkspaceCheckout("/repo"),
        runtimeKind: "opencode",
        workingDirectory: "/repo",
        identity: null,
        runtimeReadinessState: "checking",
        reusablePrompts: [],
      },
      {
        runtimeDefinitionsContext: createRuntimeDefinitionsContextValue({ loadRepoRuntimeCatalog }),
      },
    );
    try {
      await harness.mount();

      expect(loadRepoRuntimeCatalog).not.toHaveBeenCalled();
      expect(harness.getLatest().skills.skills).toEqual([]);
    } finally {
      await harness.unmount();
    }
  });
});
