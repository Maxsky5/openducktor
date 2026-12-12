import "../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import { RUNTIME_DESCRIPTORS_BY_KIND } from "@openducktor/contracts";
import type { AgentModelCatalog, AgentModelSelection } from "@openducktor/core";
import type { PropsWithChildren, ReactElement } from "react";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { createFeedbackFake } from "../../test-support/feedback-fake";
import { createHookHarness } from "../../test-support/react-hook-harness";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import type { AgentSessionIdentity } from "../../types/agent-orchestrator";
import { useModelSelectionActions } from "./use-model-selection-actions";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";

type HookArgs = Parameters<typeof useModelSelectionActions>[0];

const loadedClaudeSession: AgentSessionIdentity = {
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "claude-session-1",
  runtimeKind: "claude",
  workingDirectory: "/repo",
};

const claudeSelection: AgentModelSelection = {
  runtimeKind: "claude",
  providerId: "claude",
  modelId: "claude-opus-4-6",
  variant: "high",
  profileId: "orchestrator",
};

const claudeCatalog: AgentModelCatalog = {
  models: [
    {
      id: "claude/claude-opus-4-6",
      providerId: "claude",
      providerName: "Claude",
      modelId: "claude-opus-4-6",
      modelName: "Claude Opus 4.6",
      variants: ["low", "medium", "high", "xhigh", "max"],
      speedLevels: [{ id: "fast", label: "Fast" }],
      liveSessionUpdates: { profile: false },
    },
  ],
  defaultModelsByProvider: {
    claude: "claude-opus-4-6",
  },
};

const createBaseProps = (overrides: Partial<HookArgs> = {}): HookArgs => ({
  loadedSessionIdentity: loadedClaudeSession,
  updateAgentSessionModel: mock(async () => {}),
  applyDraftSelection: mock(() => {}),
  selectedModelSelection: claudeSelection,
  selectionCatalog: claudeCatalog,
  selectedRuntimeKind: "claude",
  ...overrides,
});

const createHarness = (initialProps: HookArgs, feedback = createFeedbackFake()) => {
  const connection = createTestClientConnection({ feedback });
  const wrapper = ({ children }: PropsWithChildren): ReactElement => (
    <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
  );
  return createHookHarness(useModelSelectionActions, initialProps, { wrapper });
};

const multiModelCatalog: AgentModelCatalog = {
  ...claudeCatalog,
  models: [
    { ...claudeCatalog.models[0]! },
    {
      ...claudeCatalog.models[0]!,
      id: "claude/claude-sonnet-4-6",
      modelId: "claude-sonnet-4-6",
      variants: ["medium", "high"],
      liveSessionUpdates: { profile: false },
      speedLevels: [{ id: "fast", label: "Fast" }],
    },
  ],
};

describe("useModelSelectionActions", () => {
  test("blocks live profile changes when model metadata disallows them", async () => {
    const updateAgentSessionModel = mock(async () => {});
    const harness = createHarness(createBaseProps({ updateAgentSessionModel }));

    await harness.mount();
    await harness.run((state) => {
      state.handleSelectAgentProfile("planner");
    });

    expect(updateAgentSessionModel).not.toHaveBeenCalled();
    await harness.unmount();
  });

  test("does not clear a loaded session when no profile selection can be resolved", async () => {
    const updateAgentSessionModel = mock(async () => {});
    const harness = createHarness(
      createBaseProps({
        selectedModelSelection: null,
        selectionCatalog: null,
        updateAgentSessionModel,
      }),
    );

    await harness.mount();
    await harness.run((state) => {
      state.handleSelectAgentProfile("planner");
    });

    expect(updateAgentSessionModel).not.toHaveBeenCalled();
    await harness.unmount();
  });

  test("blocks live variant changes that the model does not report", async () => {
    const updateAgentSessionModel = mock(async () => {});
    const harness = createHarness(createBaseProps({ updateAgentSessionModel }));

    await harness.mount();
    await harness.run((state) => {
      state.handleSelectVariant("turbo");
    });

    expect(updateAgentSessionModel).not.toHaveBeenCalled();
    await harness.unmount();
  });

  test("allows supported live Claude effort changes", async () => {
    const updateAgentSessionModel = mock(async () => {});
    const harness = createHarness(createBaseProps({ updateAgentSessionModel }));

    await harness.mount();
    await harness.run((state) => {
      state.handleSelectVariant("max");
    });

    expect(updateAgentSessionModel).toHaveBeenCalledWith(loadedClaudeSession, {
      ...claudeSelection,
      variant: "max",
    });
    await harness.unmount();
  });

  test("settles an effort change only after its failure is reported", async () => {
    const update = Promise.withResolvers<void>();
    const updateAgentSessionModel = mock(async () => {
      await update.promise;
    });
    const feedback = createFeedbackFake();
    const harness = createHarness(createBaseProps({ updateAgentSessionModel }), feedback);
    let settled = false;
    let change = Promise.resolve();

    try {
      await harness.mount();
      await harness.run((state) => {
        change = state.handleSelectVariant("xhigh").then(() => {
          settled = true;
        });
      });
      await harness.waitFor(() => updateAgentSessionModel.mock.calls.length === 1);
      expect(settled).toBe(false);

      update.reject(new Error("The runtime refused the effort."));
      await change;
      expect(settled).toBe(true);
      expect(feedback.shownOf("error")).toHaveLength(1);
    } finally {
      update.resolve();
      await harness.unmount();
    }
  });

  test("uses the loaded session runtime for active-session model changes", async () => {
    const updateAgentSessionModel = mock(async () => {});
    const harness = createHarness(
      createBaseProps({
        selectedModelSelection: null,
        selectedRuntimeKind: "opencode",
        updateAgentSessionModel,
      }),
    );

    await harness.mount();
    await harness.run((state) => {
      state.handleSelectModelPair(
        {
          runtimeKind: "claude",
          providerId: "claude",
          modelId: "claude-opus-4-6",
        },
        claudeCatalog,
      );
    });

    expect(updateAgentSessionModel).toHaveBeenCalledWith(loadedClaudeSession, {
      runtimeKind: "claude",
      providerId: "claude",
      modelId: "claude-opus-4-6",
      variant: "low",
    });
    await harness.unmount();
  });

  test("blocks foreign runtime pairs for a loaded session", async () => {
    const updateAgentSessionModel = mock(async () => {});
    const harness = createHarness(createBaseProps({ updateAgentSessionModel }));

    await harness.mount();
    await harness.run((state) => {
      state.handleSelectModelPair(
        { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
        {
          models: [
            {
              id: "openai/gpt-5",
              providerId: "openai",
              providerName: "OpenAI",
              modelId: "gpt-5",
              modelName: "GPT-5",
              variants: ["medium"],
            },
          ],
          defaultModelsByProvider: { openai: "gpt-5" },
        },
      );
    });

    expect(updateAgentSessionModel).not.toHaveBeenCalled();
    await harness.unmount();
  });

  test("applies an exact cross-runtime pair to a new-session draft", async () => {
    const applyDraftSelection = mock(() => {});
    const harness = createHarness(
      createBaseProps({
        loadedSessionIdentity: null,
        applyDraftSelection,
      }),
    );

    await harness.mount();
    await harness.run((state) => {
      state.handleSelectModelPair(
        { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
        {
          models: [
            {
              id: "openai/gpt-5",
              providerId: "openai",
              providerName: "OpenAI",
              modelId: "gpt-5",
              modelName: "GPT-5",
              variants: ["medium"],
            },
          ],
          defaultModelsByProvider: { openai: "gpt-5" },
        },
      );
    });

    expect(applyDraftSelection).toHaveBeenCalledWith({
      runtimeKind: "codex",
      providerId: "openai",
      modelId: "gpt-5",
      variant: "medium",
    });
    await harness.unmount();
  });

  test("keeps the supported effort and speed in a cross-runtime draft change", async () => {
    const applyDraftSelection = mock(() => {});
    const feedback = createFeedbackFake();
    const harness = createHarness(
      createBaseProps({
        loadedSessionIdentity: null,
        applyDraftSelection,
        selectedModelSelection: { ...claudeSelection, speed: "fast" },
      }),
      feedback,
    );

    await harness.mount();
    await harness.run((state) => {
      state.handleSelectModelPair(
        { runtimeKind: "codex", providerId: "openai", modelId: "gpt-5" },
        {
          models: [
            {
              id: "openai/gpt-5",
              providerId: "openai",
              providerName: "OpenAI",
              modelId: "gpt-5",
              modelName: "GPT-5",
              variants: ["medium", "high"],
              // Codex calls the "Fast" level `priority`.
              speedLevels: [{ id: "priority", label: "Fast" }],
            },
          ],
          defaultModelsByProvider: { openai: "gpt-5" },
        },
      );
    });

    expect(applyDraftSelection).toHaveBeenCalledWith({
      runtimeKind: "codex",
      providerId: "openai",
      modelId: "gpt-5",
      variant: "high",
      speed: "priority",
    });
    expect(feedback.shownOf("info")).toEqual([]);
    await harness.unmount();
  });

  test.each([
    { live: true, speed: "fast", expected: { ...claudeSelection, speed: "fast" } },
    { live: false, speed: "standard", expected: claudeSelection },
  ])("applies speed $speed to the selected model with live=$live", async (change) => {
    const updateAgentSessionModel = mock(async () => {});
    const applyDraftSelection = mock(() => {});
    const harness = createHarness(
      createBaseProps({
        loadedSessionIdentity: change.live ? loadedClaudeSession : null,
        selectedModelSelection: { ...claudeSelection, speed: "fast" },
        updateAgentSessionModel,
        applyDraftSelection,
      }),
    );

    await harness.mount();
    await harness.run((state) => state.handleSelectSpeed(change.speed));

    if (change.live)
      expect(updateAgentSessionModel).toHaveBeenCalledWith(loadedClaudeSession, change.expected);
    else expect(applyDraftSelection).toHaveBeenCalledWith(change.expected);
    await harness.unmount();
  });

  test("resets speed and notifies when the next model does not support it", async () => {
    const feedback = createFeedbackFake();
    const updateAgentSessionModel = mock(async () => {});
    const selectionCatalog: AgentModelCatalog = {
      ...claudeCatalog,
      models: [
        { ...claudeCatalog.models[0]!, speedLevels: [{ id: "fast", label: "Fast" }] },
        { ...claudeCatalog.models[0]!, id: "claude/sonnet", modelId: "sonnet", speedLevels: [] },
      ],
    };
    const harness = createHarness(
      createBaseProps({
        selectedModelSelection: { ...claudeSelection, speed: "fast" },
        selectionCatalog,
        updateAgentSessionModel,
      }),
      feedback,
    );

    try {
      await harness.mount();
      await harness.run((state) => {
        state.handleSelectModelPair(
          { runtimeKind: "claude", providerId: "claude", modelId: "sonnet" },
          selectionCatalog,
        );
      });

      expect(updateAgentSessionModel).toHaveBeenCalledWith(
        loadedClaudeSession,
        expect.not.objectContaining({ speed: expect.anything() }),
      );
      expect(feedback.shownOf("info")).toHaveLength(1);
    } finally {
      await harness.unmount();
    }
  });

  test("surfaces live model update failures", async () => {
    const feedback = createFeedbackFake();
    const updateAgentSessionModel = mock(async () => {
      throw new Error("live update failed");
    });
    const harness = createHarness(createBaseProps({ updateAgentSessionModel }), feedback);

    try {
      await harness.mount();
      await harness.run((state) => {
        state.handleSelectVariant("xhigh");
      });
      await harness.waitFor(() => feedback.shownOf("error").length === 1);

      expect(feedback.shownOf("error")).toEqual([
        {
          kind: "error",
          message: "Failed to update model",
          options: { description: "live update failed" },
        },
      ]);
    } finally {
      await harness.unmount();
    }
  });

  test.each([
    { setting: "effort", speedFirst: true },
    { setting: "effort", speedFirst: false },
    { setting: "model", speedFirst: true },
    { setting: "model", speedFirst: false },
  ])(
    "preserves overlapping speed and $setting changes with speedFirst=$speedFirst",
    async (change) => {
      const firstUpdate = Promise.withResolvers<void>();
      const updateAgentSessionModel = mock(async () => {
        if (updateAgentSessionModel.mock.calls.length === 1) await firstUpdate.promise;
      });
      const harness = createHarness(
        createBaseProps({ selectionCatalog: multiModelCatalog, updateAgentSessionModel }),
      );
      let speedChange = Promise.resolve();
      const changeSetting = (state: ReturnType<typeof useModelSelectionActions>) => {
        if (change.setting === "effort") state.handleSelectVariant("xhigh");
        else
          state.handleSelectModelPair(
            { runtimeKind: "claude", providerId: "claude", modelId: "claude-sonnet-4-6" },
            multiModelCatalog,
          );
      };

      try {
        await harness.mount();
        await harness.run((state) => {
          if (change.speedFirst) speedChange = state.handleSelectSpeed("fast");
          else changeSetting(state);
        });
        await harness.run((state) => {
          if (change.speedFirst) changeSetting(state);
          else speedChange = state.handleSelectSpeed("fast");
        });

        // The second change builds on the first at once, without waiting for its write.
        expect(updateAgentSessionModel).toHaveBeenCalledTimes(2);
        expect(updateAgentSessionModel).toHaveBeenLastCalledWith(loadedClaudeSession, {
          ...claudeSelection,
          ...(change.setting === "effort"
            ? { variant: "xhigh" }
            : { modelId: "claude-sonnet-4-6" }),
          speed: "fast",
        });
        firstUpdate.resolve();
        await speedChange;
      } finally {
        firstUpdate.resolve();
        await speedChange;
        await harness.unmount();
      }
    },
  );

  test.each([true, false])(
    "builds a quick second change on the first one, and reports the failed first with speedFirst=%s",
    async (speedFirst) => {
      const firstUpdate = Promise.withResolvers<void>();
      const failure = new Error("setting update failed");
      const feedback = createFeedbackFake();
      const updateAgentSessionModel = mock(async () => {
        if (updateAgentSessionModel.mock.calls.length === 1) await firstUpdate.promise;
      });
      const harness = createHarness(createBaseProps({ updateAgentSessionModel }), feedback);
      let speedResult: Promise<void | unknown> = Promise.resolve();

      try {
        await harness.mount();
        await harness.run((state) => {
          if (speedFirst)
            speedResult = state.handleSelectSpeed("fast").catch((cause: unknown) => cause);
          else state.handleSelectVariant("xhigh");
        });
        await harness.run((state) => {
          if (speedFirst) state.handleSelectVariant("xhigh");
          else speedResult = state.handleSelectSpeed("fast").catch((cause: unknown) => cause);
        });

        expect(updateAgentSessionModel).toHaveBeenCalledTimes(2);
        expect(updateAgentSessionModel).toHaveBeenLastCalledWith(loadedClaudeSession, {
          ...claudeSelection,
          variant: "xhigh",
          speed: "fast",
        });
        firstUpdate.reject(failure);
        const result = await speedResult;
        if (speedFirst) {
          expect(result).toBe(failure);
          expect(feedback.shownOf("error")).toEqual([]);
        } else {
          expect(result).toBeUndefined();
          await harness.waitFor(() => feedback.shownOf("error").length === 1);
          expect(feedback.shownOf("error")).toEqual([
            {
              kind: "error",
              message: "Failed to update model",
              options: { description: failure.message },
            },
          ]);
        }
      } finally {
        firstUpdate.resolve();
        await speedResult;
        await harness.unmount();
      }
    },
  );

  test("builds each change on the selection of the shown session across navigation", async () => {
    const firstUpdate = Promise.withResolvers<void>();
    const updateAgentSessionModel = mock(async () => {
      if (updateAgentSessionModel.mock.calls.length === 1) await firstUpdate.promise;
    });
    const props = createBaseProps({ updateAgentSessionModel });
    const harness = createHarness(props);
    const otherSession = { ...loadedClaudeSession, workingDirectory: "/other-repo" };
    let speedChange = Promise.resolve();

    try {
      await harness.mount();
      await harness.run((state) => {
        speedChange = state.handleSelectSpeed("fast");
        state.handleSelectVariant("xhigh");
      });
      await harness.update({ ...props, loadedSessionIdentity: otherSession });
      await harness.run((state) => state.handleSelectSpeed("fast"));
      expect(updateAgentSessionModel).toHaveBeenCalledTimes(3);
      expect(updateAgentSessionModel).toHaveBeenLastCalledWith(otherSession, {
        ...claudeSelection,
        speed: "fast",
      });

      // Returning to the first session builds on the pending changes that its store shows.
      await harness.update({
        ...props,
        selectedModelSelection: { ...claudeSelection, variant: "xhigh", speed: "fast" },
      });
      await harness.run((state) => {
        void state.handleSelectVariant("low");
      });
      expect(updateAgentSessionModel).toHaveBeenCalledTimes(4);
      firstUpdate.resolve();
      await speedChange;
      expect(updateAgentSessionModel).toHaveBeenLastCalledWith(loadedClaudeSession, {
        ...claudeSelection,
        variant: "low",
        speed: "fast",
      });
    } finally {
      firstUpdate.resolve();
      await speedChange;
      await harness.unmount();
    }
  });

  test("rejects a queued speed change when the accepted model no longer supports it", async () => {
    const firstUpdate = Promise.withResolvers<void>();
    const updateAgentSessionModel = mock(async () => {
      await firstUpdate.promise;
    });
    const selectionCatalog: AgentModelCatalog = {
      ...multiModelCatalog,
      models: multiModelCatalog.models.map((model) => ({
        ...model,
        speedLevels: model.modelId === "claude-sonnet-4-6" ? [] : model.speedLevels,
      })),
    };
    const harness = createHarness(createBaseProps({ selectionCatalog, updateAgentSessionModel }));
    let speedResult: Promise<unknown> = Promise.resolve();

    try {
      await harness.mount();
      await harness.run((state) => {
        state.handleSelectModelPair(
          { runtimeKind: "claude", providerId: "claude", modelId: "claude-sonnet-4-6" },
          selectionCatalog,
        );
        speedResult = state.handleSelectSpeed("fast").catch((cause: unknown) => cause);
      });
      firstUpdate.resolve();
      expect(await speedResult).toEqual(
        new Error(
          "The selected model does not support this speed. Choose Standard or a supported speed.",
        ),
      );
      expect(updateAgentSessionModel).toHaveBeenCalledTimes(1);
    } finally {
      firstUpdate.resolve();
      await speedResult;
      await harness.unmount();
    }
  });

  test("ignores reselecting the already-selected model pair so unlisted options stay intact", async () => {
    const updateAgentSessionModel = mock(async () => {});
    const harness = createHarness(
      createBaseProps({
        selectedModelSelection: {
          ...claudeSelection,
          variant: "legacy-effort",
          speed: "legacy-speed",
        },
        updateAgentSessionModel,
      }),
    );

    await harness.mount();
    await harness.run((state) => {
      state.handleSelectModelPair(
        { runtimeKind: "claude", providerId: "claude", modelId: "claude-opus-4-6" },
        claudeCatalog,
      );
    });

    expect(updateAgentSessionModel).not.toHaveBeenCalled();
    await harness.unmount();
  });

  test("shows the Standard speed notice only after the host accepts the model change", async () => {
    const feedback = createFeedbackFake();
    let shouldFail = true;
    const updateAgentSessionModel = mock(async () => {
      if (shouldFail) {
        throw new Error("model switch refused");
      }
    });
    const selectionCatalog: AgentModelCatalog = {
      ...claudeCatalog,
      models: [
        { ...claudeCatalog.models[0]!, speedLevels: [{ id: "fast", label: "Fast" }] },
        { ...claudeCatalog.models[0]!, id: "claude/sonnet", modelId: "sonnet", speedLevels: [] },
      ],
    };
    const harness = createHarness(
      createBaseProps({
        selectedModelSelection: { ...claudeSelection, speed: "fast" },
        selectionCatalog,
        updateAgentSessionModel,
      }),
      feedback,
    );

    try {
      await harness.mount();
      await harness.run((state) => {
        state.handleSelectModelPair(
          { runtimeKind: "claude", providerId: "claude", modelId: "sonnet" },
          selectionCatalog,
        );
      });
      await harness.waitFor(() => feedback.shownOf("error").length === 1);

      expect(feedback.shownOf("error")).toHaveLength(1);
      expect(feedback.shownOf("info")).toEqual([]);

      shouldFail = false;
      await harness.update(
        createBaseProps({
          selectedModelSelection: { ...claudeSelection, speed: "fast" },
          selectionCatalog,
          updateAgentSessionModel,
        }),
      );
      await harness.run((state) => {
        state.handleSelectModelPair(
          { runtimeKind: "claude", providerId: "claude", modelId: "sonnet" },
          selectionCatalog,
        );
      });
      await harness.waitFor(() => feedback.shownOf("info").length === 1);

      expect(feedback.shownOf("info")).toHaveLength(1);
    } finally {
      await harness.unmount();
    }
  });

  test("rejects selecting an unavailable agent profile and skips reselecting the active profile", async () => {
    const writes: AgentModelSelection[] = [];
    const feedback = createFeedbackFake();
    const opencodeSession: AgentSessionIdentity = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "opencode-session-1",
      runtimeKind: "opencode",
      workingDirectory: "/repo",
    };
    const opencodeCatalog: AgentModelCatalog = {
      runtime: RUNTIME_DESCRIPTORS_BY_KIND.opencode,
      models: [
        {
          id: "anthropic/claude-opus-4-6",
          providerId: "anthropic",
          providerName: "Anthropic",
          modelId: "claude-opus-4-6",
          modelName: "Claude Opus 4.6",
          variants: ["medium", "high"],
          liveSessionUpdates: { profile: true },
        },
      ],
      defaultModelsByProvider: { anthropic: "claude-opus-4-6" },
      profiles: [{ name: "primary", mode: "primary" }],
    };
    const initialSelection: AgentModelSelection = {
      runtimeKind: "opencode",
      providerId: "anthropic",
      modelId: "claude-opus-4-6",
      variant: "medium",
      profileId: "primary",
    };
    const updateAgentSessionModel = mock(
      async (_session: AgentSessionIdentity, selection: AgentModelSelection | null) => {
        if (selection) writes.push(selection);
      },
    );
    const harness = createHarness(
      createBaseProps({
        loadedSessionIdentity: opencodeSession,
        selectedRuntimeKind: "opencode",
        selectedModelSelection: initialSelection,
        selectionCatalog: opencodeCatalog,
        updateAgentSessionModel,
      }),
      feedback,
    );

    try {
      await harness.mount();
      await harness.run((state) => {
        state.handleSelectAgentProfile("primary");
        state.handleSelectAgentProfile("missing-profile");
      });
      await harness.waitFor(() => feedback.shownOf("error").length === 1);

      expect(writes).toEqual([]);
      expect(feedback.shownOf("error")[0]?.options?.description).toContain("agent");
    } finally {
      await harness.unmount();
    }
  });

  test("restores optimistic selection refs on rejection so retrying without a prop change succeeds", async () => {
    const feedback = createFeedbackFake();
    const opencodeSession: AgentSessionIdentity = {
      runnerId: TEST_RUNNER_ID,
      externalSessionId: "opencode-session-retry",
      runtimeKind: "opencode",
      workingDirectory: "/repo",
    };
    const opencodeCatalog: AgentModelCatalog = {
      runtime: RUNTIME_DESCRIPTORS_BY_KIND.opencode,
      models: [
        {
          id: "anthropic/claude-opus-4-6",
          providerId: "anthropic",
          providerName: "Anthropic",
          modelId: "claude-opus-4-6",
          modelName: "Claude Opus 4.6",
          variants: ["medium", "high"],
          liveSessionUpdates: { profile: true },
        },
        {
          id: "anthropic/claude-sonnet-4-6",
          providerId: "anthropic",
          providerName: "Anthropic",
          modelId: "claude-sonnet-4-6",
          modelName: "Claude Sonnet 4.6",
          variants: ["medium", "high"],
          liveSessionUpdates: { profile: true },
        },
      ],
      defaultModelsByProvider: { anthropic: "claude-opus-4-6" },
      profiles: [
        { name: "primary", mode: "primary" },
        { name: "builder", mode: "primary" },
      ],
    };
    const initialSelection: AgentModelSelection = {
      runtimeKind: "opencode",
      providerId: "anthropic",
      modelId: "claude-opus-4-6",
      variant: "medium",
      profileId: "primary",
    };
    let rejectNext = true;
    const updateAgentSessionModel = mock(async () => {
      if (rejectNext) {
        rejectNext = false;
        throw new Error("busy");
      }
    });
    const harness = createHarness(
      createBaseProps({
        loadedSessionIdentity: opencodeSession,
        selectedRuntimeKind: "opencode",
        selectedModelSelection: initialSelection,
        selectionCatalog: opencodeCatalog,
        updateAgentSessionModel,
      }),
      feedback,
    );

    try {
      await harness.mount();

      // Reject model change without updating props, then retry the exact same model.
      await harness.run((state) => {
        state.handleSelectModelPair(
          { runtimeKind: "opencode", providerId: "anthropic", modelId: "claude-sonnet-4-6" },
          opencodeCatalog,
        );
      });
      await harness.waitFor(() => feedback.shownOf("error").length === 1);
      await harness.run((state) => {
        state.handleSelectModelPair(
          { runtimeKind: "opencode", providerId: "anthropic", modelId: "claude-sonnet-4-6" },
          opencodeCatalog,
        );
      });
      expect(updateAgentSessionModel).toHaveBeenCalledTimes(2);

      // Reset to initial selection via rejected effort change, then retry effort.
      rejectNext = true;
      await harness.run((state) => {
        void state.handleSelectVariant("high");
      });
      await harness.waitFor(() => feedback.shownOf("error").length === 2);
      await harness.run((state) => {
        void state.handleSelectVariant("high");
      });
      expect(updateAgentSessionModel).toHaveBeenCalledTimes(4);

      // Reject profile change, then retry the same profile without prop changes.
      rejectNext = true;
      await harness.run((state) => {
        state.handleSelectAgentProfile("builder");
      });
      await harness.waitFor(() => feedback.shownOf("error").length === 3);
      await harness.run((state) => {
        state.handleSelectAgentProfile("builder");
      });
      expect(updateAgentSessionModel).toHaveBeenCalledTimes(6);
    } finally {
      await harness.unmount();
    }
  });
});
