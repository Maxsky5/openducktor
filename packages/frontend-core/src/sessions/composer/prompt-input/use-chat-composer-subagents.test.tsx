import "../../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import type {
  AgentSubagentCatalog,
  AgentRuntimeCatalog,
  LoadAgentRuntimeCatalogInput,
} from "@openducktor/core";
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
  test("does not query when subagent references are unsupported", async () => {
    const loadRuntimeCatalog = mock(async () => catalogFixture);
    const harness = createHookHarness(
      useChatComposerSubagents,
      {
        promptInputRuntime: sessionRuntime,
        supportsSubagentReferences: false,
        loadRuntimeCatalog,
      },
      { wrapper },
    );

    try {
      await harness.mount();

      expect(loadRuntimeCatalog).not.toHaveBeenCalled();
      expect(harness.getLatest()).toMatchObject({
        subagentCatalog: EMPTY_CATALOG,
        subagents: [],
        subagentsError: null,
        isSubagentsLoading: false,
      });
    } finally {
      await harness.unmount();
    }
  });

  test("keeps waiting runtimes silent until a runtime ref is available", async () => {
    const loadRuntimeCatalog = mock(async () => catalogFixture);
    const harness = createHookHarness(
      useChatComposerSubagents,
      {
        promptInputRuntime: {
          state: "waiting",
          runtimeKind: "opencode",
          message: "File search is unavailable until the runtime is ready.",
        },
        supportsSubagentReferences: true,
        loadRuntimeCatalog,
      },
      { wrapper },
    );

    try {
      await harness.mount();

      expect(loadRuntimeCatalog).not.toHaveBeenCalled();
      expect(harness.getLatest()).toMatchObject({
        subagentCatalog: EMPTY_CATALOG,
        subagents: [],
        subagentsError: null,
        isSubagentsLoading: false,
      });
    } finally {
      await harness.unmount();
    }
  });

  test("surfaces session-scoped runtime context errors without querying subagents", async () => {
    const loadRuntimeCatalog = mock(async () => catalogFixture);
    const harness = createHookHarness(
      useChatComposerSubagents,
      {
        promptInputRuntime: {
          state: "unavailable",
          runtimeKind: "opencode",
          error: "Selected session runtime context is missing working directory.",
        },
        supportsSubagentReferences: true,
        loadRuntimeCatalog,
      },
      { wrapper },
    );

    try {
      await harness.mount();

      expect(loadRuntimeCatalog).not.toHaveBeenCalled();
      expect(harness.getLatest().subagents).toEqual([]);
      expect(harness.getLatest().subagentsError).toBe(
        "Selected session runtime context is missing working directory.",
      );
    } finally {
      await harness.unmount();
    }
  });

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

  test("retries the combined catalog after a failed read", async () => {
    const catalog: AgentSubagentCatalog = {
      subagents: [{ id: "reviewer", name: "reviewer", label: "Reviewer" }],
    };
    let attempts = 0;
    const loadRuntimeCatalog = mock(async (_input: LoadAgentRuntimeCatalogInput) => {
      attempts += 1;
      return attempts === 1
        ? { subagents: { status: "failed" as const, message: "Subagent list offline." } }
        : createRuntimeCatalogFixture({ subagents: catalog });
    });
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
      await harness.waitFor((state) => state.subagentsError === "Subagent list offline.");
      expect(harness.getLatest().retrySubagents).not.toBeNull();

      await harness.run((state) => state.retrySubagents?.());
      await harness.waitFor((state) => state.subagents.length === 1);

      expect(loadRuntimeCatalog).toHaveBeenCalledTimes(2);
      expect(loadRuntimeCatalog.mock.calls[1]).toEqual([sessionRuntime.runtimeRef]);
      expect(harness.getLatest().subagentsError).toBeNull();
    } finally {
      await harness.unmount();
    }
  });
});
