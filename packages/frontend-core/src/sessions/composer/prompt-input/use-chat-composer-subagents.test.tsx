import "../../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import type { AgentSubagentCatalog, AgentRuntimeCatalog } from "@openducktor/core";
import { IsolatedRuntimeQueryWrapper } from "../../../test-support/isolated-runtime-query-wrapper";
import { enableReactActEnvironment } from "../../../test-support/react-act-environment";
import { createHookHarness } from "../../../test-support/react-hook-harness";
import { createRuntimeCatalogFixture } from "../../../test-support/shared-test-fixtures";
import type { ChatComposerPromptInputRuntime } from "./chat-composer-prompt-input-runtime";
import { useChatComposerSubagents } from "./use-chat-composer-subagents";
import { TEST_RUNNER_ID } from "../../../test-support/runner-fixture";

enableReactActEnvironment();

const wrapper = IsolatedRuntimeQueryWrapper;

const EMPTY_CATALOG: AgentSubagentCatalog = { subagents: [] };
const catalogFixture: AgentRuntimeCatalog = createRuntimeCatalogFixture({
  subagents: EMPTY_CATALOG,
});

const sessionRuntime: ChatComposerPromptInputRuntime = {
  state: "available",
  scope: "session",
  runtimeRef: {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "workspace-1",
    runtimeKind: "opencode",
    workingDirectory: "/repo/worktree",
  },
};

describe("useChatComposerSubagents", () => {
  test.each([
    {
      reason: "waiting for a runtime",
      promptInputRuntime: {
        state: "waiting" as const,
        runtimeKind: "opencode" as const,
        message: "File search is unavailable until the runtime is ready.",
      },
      supportsSubagentReferences: true,
    },
    {
      reason: "references are unsupported",
      promptInputRuntime: sessionRuntime,
      supportsSubagentReferences: false,
    },
  ])(
    "skips the subagent catalog when $reason",
    async ({ promptInputRuntime, supportsSubagentReferences }) => {
      const loadRuntimeCatalog = mock(async () => catalogFixture);
      const harness = createHookHarness(
        useChatComposerSubagents,
        { promptInputRuntime, supportsSubagentReferences, loadRuntimeCatalog },
        { wrapper },
      );

      try {
        await harness.mount();

        expect(loadRuntimeCatalog).not.toHaveBeenCalled();
        expect(harness.getLatest()).toMatchObject({
          subagents: [],
          subagentsError: null,
          isSubagentsLoading: false,
        });
      } finally {
        await harness.unmount();
      }
    },
  );

  test("reads session-scoped subagents using the session working directory", async () => {
    const catalog: AgentSubagentCatalog = {
      subagents: [
        {
          id: "reviewer",
          name: "reviewer",
          label: "Reviewer",
        },
      ],
    };
    const catalogFixture = createRuntimeCatalogFixture({ subagents: catalog });
    const loadRuntimeCatalog = mock(async () => catalogFixture);
    const harness = createHookHarness(
      useChatComposerSubagents,
      {
        promptInputRuntime: sessionRuntime,
        supportsSubagentReferences: true,
        loadRuntimeCatalog,
      },
      { wrapper },
    );

    try {
      await harness.mount();
      await harness.waitFor((state) => state.subagents.length === 1);

      expect(loadRuntimeCatalog).toHaveBeenCalledWith({
        runnerId: TEST_RUNNER_ID,
        workspaceId: "workspace-1",
        runtimeKind: "opencode",
        workingDirectory: "/repo/worktree",
      });
      expect(harness.getLatest().subagents).toEqual(catalog.subagents);
    } finally {
      await harness.unmount();
    }
  });
});
