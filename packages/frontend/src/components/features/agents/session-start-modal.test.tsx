import { describe, expect, mock, test } from "bun:test";

import {
  fireEvent,
  render as renderWithoutConnection,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { act, createElement, type ReactElement } from "react";
import { MemoryRouter } from "react-router";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  RuntimeDefinitionsContext,
  useRuntimeDefinitionsContext,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import { createRuntimeDefinitionsContextValue } from "@openducktor/frontend-core/test-support/runtime-hook-harness";
import { AppRuntimeProvider } from "@openducktor/frontend-core/app-state/providers/app-runtime-provider";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import type { SessionStartModalModel } from "@openducktor/frontend-core/sessions/start/session-start-modal-model";
import { SessionStartModal } from "./session-start-modal";
import {
  CLAUDE_RUNTIME_DESCRIPTOR,
  OPENCODE_RUNTIME_DESCRIPTOR,
  REMOTE_SUBAGENTS_CAPABILITY,
} from "@openducktor/contracts";
import { runnersForDisplay } from "@openducktor/core";
import { runnerBlockReason } from "@openducktor/frontend-core/connection/runner-selection";
import {
  testTwoRunnerWorkspace,
  testWorkspaceCheckout,
  seedTestRunner,
  testRunnerChoice,
  TEST_RUNNER_ID,
} from "@openducktor/frontend-core/test-support/runner-fixture";

/** The modal reads its connection for feedback, as in the app. */
const render = (ui: ReactElement) => renderWithoutConnection(ui, { wrapper: QueryProvider });

const noop = () => {};
const existingSessionOption = (externalSessionId: string) => ({
  value: `opencode\u0000${externalSessionId}\u0000/repo/worktree`,
  sourceSession: {
    runnerId: TEST_RUNNER_ID,
    externalSessionId,
    runtimeKind: "opencode" as const,
    workingDirectory: "/repo/worktree",
  },
  label: "Session #1",
});

const createModel = (overrides: Partial<SessionStartModalModel> = {}): SessionStartModalModel => ({
  open: true,
  phase: { kind: "choices" },
  onContinueInBackground: noop,
  onEditChoices: noop,
  title: "Start Builder session",
  confirmLabel: "Start session",
  cancelLabel: "Cancel",
  selectedModelSelection: {
    profileId: "builder",
    providerId: "openai",
    modelId: "gpt-5.4",
    variant: "default",
  },
  selectedRuntimeKind: "opencode",
  modelPickerRuntimes: [
    {
      descriptor: OPENCODE_RUNTIME_DESCRIPTOR,
      isEnabledForFavorites: true,
      resource: {
        status: "ready",
        catalog: {
          runtime: OPENCODE_RUNTIME_DESCRIPTOR,
          models: [
            {
              id: "openai/gpt-5.4",
              providerId: "openai",
              providerName: "OpenAI",
              modelId: "gpt-5.4",
              modelName: "GPT-5.4",
              variants: ["default"],
            },
          ],
          defaultModelsByProvider: {},
        },
      },
    },
  ],
  favoriteState: {
    favorites: [],
    isLoading: false,
    readError: null,
    isMutationPending: false,
    mutationError: null,
    canMutate: true,
    toggleFavorite: noop,
    retryRead: noop,
    retryMutation: noop,
  },
  supportsProfiles: true,
  supportsVariants: true,
  selectionCatalogError: null,
  isSelectionCatalogLoading: false,
  runtimeDefinitionsError: null,
  isRuntimeDefinitionsLoading: false,
  onRetryRuntimeDefinitions: noop,
  runtimeSettingsError: null,
  isRuntimeSettingsLoading: false,
  hasRuntimeSettingsSnapshot: true,
  onRetryRuntimeSettings: noop,
  runtimeProfileOptions: [{ value: "builder", label: "Builder" }],
  variantOptions: [{ value: "default", label: "Default" }],
  availableStartModes: ["fresh"],
  selectedStartMode: "fresh",
  existingSessionOptions: [],
  selectedSourceSessionValue: "",
  onSelectStartMode: noop,
  onSelectSourceSessionValue: noop,
  onSelectRuntimeProfile: noop,
  onSelectModelPair: noop,
  onSelectVariant: noop,
  allowRunInBackground: true,
  isStarting: false,
  onOpenChange: noop,
  onConfirm: noop,
  ...overrides,
});

const ProviderBackedSessionStartModal = () => {
  const runtimeState = useRuntimeDefinitionsContext();
  return (
    <SessionStartModal
      model={createModel({
        selectedModelSelection: {
          runtimeKind: "opencode",
          profileId: "builder",
          providerId: "openai",
          modelId: "gpt-5.4",
          variant: "default",
        },
        runtimeDefinitionsError: runtimeState.runtimeDefinitionsError,
        isRuntimeDefinitionsLoading: runtimeState.isLoadingRuntimeDefinitions,
        onRetryRuntimeDefinitions: () => void runtimeState.refreshRuntimeDefinitions(),
        runtimeSettingsError: runtimeState.runtimeSettingsError,
        isRuntimeSettingsLoading: runtimeState.isLoadingRuntimeSettings,
        hasRuntimeSettingsSnapshot: runtimeState.hasRuntimeSettingsSnapshot,
        onRetryRuntimeSettings: () => void runtimeState.refreshRuntimeSettings(),
      })}
    />
  );
};

const getFieldButton = (testId: string): HTMLButtonElement => {
  const button = screen.getByTestId(testId).querySelector("button");
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`Expected ${testId} combobox button`);
  }
  return button;
};

describe("SessionStartModal", () => {
  test("keeps choices mounted while pending and shows progress after a worktree is created", async () => {
    const connection = createTestClientConnection();
    const startupAttemptId = connection.startupAttempts.begin({
      origin: {
        workspaceId: "workspace",
        runnerId: TEST_RUNNER_ID,
        scope: { kind: "task", taskId: "task", role: "build" },
      },
      label: "Start Builder session",
      presentation: "dialog",
    });
    const onOpenChange = mock(() => {});
    const onContinueInBackground = mock(() => {});
    const model = createModel({ onOpenChange, onContinueInBackground });
    const view = renderWithoutConnection(
      <QueryProvider connection={connection}>
        <SessionStartModal model={model} />
      </QueryProvider>,
    );
    try {
      const dialog = view.getByRole("dialog");
      const submit = view.getByRole("button", { name: "Start session" });
      const form = submit.closest("form");
      view.rerender(
        <QueryProvider connection={connection}>
          <SessionStartModal
            model={{ ...model, isStarting: true, phase: { kind: "progress", startupAttemptId } }}
          />
        </QueryProvider>,
      );
      expect(view.getByRole("dialog")).toBe(dialog);
      expect(view.getByRole("button", { name: "Starting…" })).toBe(submit);
      expect(submit.closest("form")).toBe(form);
      expect(submit.hasAttribute("disabled")).toBe(true);
      expect(submit.getAttribute("aria-busy")).toBe("true");
      expect(submit.querySelector("svg")).not.toBeNull();
      expect(view.queryByRole("region", { name: "Session startup details" })).toBeNull();
      expect(
        view.getByTestId("session-start-model-picker-field").closest("fieldset")?.disabled,
      ).toBe(true);
      expect(view.queryByRole("button", { name: "Close" })).toBeNull();
      fireEvent.keyDown(dialog, { key: "Escape" });
      expect(onOpenChange).not.toHaveBeenCalled();
      fireEvent.click(view.getByRole("button", { name: "Continue in background" }));
      expect(onContinueInBackground).toHaveBeenCalledTimes(1);
      await act(async () => {
        await connection.startupAttempts.operation(startupAttemptId, async (context) => ({
          startupProgress: {
            context,
            hostInstanceId: "host",
            revision: 1,
            workspaceId: "workspace",
            scope: { kind: "task", taskId: "task", role: "build" },
            phase: "running",
            ownership: { state: "not_saved" },
            steps: [
              {
                id: "checkout",
                label: "Create worktree",
                state: "completed",
                details: [],
                resources: [{ kind: "worktree", value: "/repo/worktree", state: "created" }],
              },
            ],
          },
        }));
      });
      expect(view.getByRole("dialog")).toBe(dialog);
      expect(view.queryByRole("button", { name: "Start session" })).toBeNull();
      expect(view.getByRole("list", { name: "Session startup steps" })).toBeDefined();
      expect(view.getByText("Create worktree")).toBeDefined();
      expect(view.getByRole("button", { name: "Continue in background" })).toBeDefined();
    } finally {
      view.unmount();
      await connection.dispose();
    }
  });

  test("keeps recovery mounted while retrying a client failure without a worktree trace", async () => {
    const connection = createTestClientConnection();
    const startupAttemptId = connection.startupAttempts.begin({
      origin: {
        workspaceId: "workspace",
        runnerId: TEST_RUNNER_ID,
        scope: { kind: "task", taskId: "task", role: "build" },
      },
      label: "Start Builder session",
      presentation: "dialog",
    });
    const view = renderWithoutConnection(
      <QueryProvider connection={connection}>
        <SessionStartModal model={createModel({ phase: { kind: "progress", startupAttemptId } })} />
      </QueryProvider>,
    );
    try {
      await act(async () => {
        connection.startupAttempts.fail(startupAttemptId, "The start request failed. Retry it.");
      });
      const recovery = view.getByRole("region", { name: "Session startup details" });
      expect(view.getByRole("alert").textContent).toContain("The start request failed. Retry it.");
      const footer = view.baseElement.querySelector<HTMLElement>('[data-slot="dialog-footer"]');
      if (!footer) throw new Error("Expected the dialog footer.");
      expect(within(footer).getByRole("button", { name: "Close" })).toBeDefined();
      expect(view.queryByRole("button", { name: "Edit choices" })).toBeNull();
      await act(async () => {
        await connection.startupAttempts.operation(startupAttemptId, async (context) => ({
          startupProgress: {
            context,
            hostInstanceId: "host",
            revision: 1,
            workspaceId: "workspace",
            scope: { kind: "task", taskId: "task", role: "build" },
            phase: "running",
            ownership: { state: "not_saved" },
            steps: [{ id: "runtime", label: "Prepare runtime", state: "running", details: [] }],
          },
        }));
      });
      expect(view.getByRole("region", { name: "Session startup details" })).toBe(recovery);
      expect(view.queryByTestId("session-start-model-picker-field")).toBeNull();
      expect(view.queryByRole("alert")).toBeNull();
      expect(view.queryByRole("list", { name: "Session startup steps" })).toBeNull();
    } finally {
      view.unmount();
      await connection.dispose();
    }
  });

  test("right-aligns startup actions when the attempt has unsaved choices", async () => {
    const connection = createTestClientConnection();
    const startupAttemptId = connection.startupAttempts.begin({
      origin: {
        workspaceId: "workspace",
        runnerId: TEST_RUNNER_ID,
        scope: { kind: "task", taskId: "task", role: "build" },
      },
      label: "Start Builder session",
      presentation: "dialog",
    });
    const view = renderWithoutConnection(
      <QueryProvider connection={connection}>
        <SessionStartModal model={createModel({ phase: { kind: "progress", startupAttemptId } })} />
      </QueryProvider>,
    );
    try {
      await act(async () => {
        connection.startupAttempts.rejectBeforeDispatch(
          startupAttemptId,
          "The start request failed. Retry it.",
        );
      });
      const footer = view.baseElement.querySelector<HTMLElement>('[data-slot="dialog-footer"]');
      if (!footer) throw new Error("Expected the dialog footer.");
      const actions = footer.lastElementChild;
      expect(actions?.textContent).toContain("Edit choices");
      expect(actions?.className).toContain("items-end");
      expect(actions?.className).toContain("self-end");
      expect(actions?.className).toContain("sm:self-auto");
    } finally {
      view.unmount();
      await connection.dispose();
    }
  });

  test("renders one full-width unified model picker replacing separate effort and profile fields", () => {
    const view = render(<SessionStartModal model={createModel()} />);
    try {
      const modelField = view.getByTestId("session-start-model-picker-field");
      expect(modelField).toBeTruthy();
      expect(view.queryByTestId("session-start-variant-field")).toBeNull();
      expect(view.queryByTestId("session-start-runtime-profile-field")).toBeNull();
      expect(view.getByRole("dialog").classList.contains("sm:max-w-2xl")).toBe(true);
    } finally {
      view.unmount();
    }
  });

  test("submits through the form action", () => {
    const onConfirm = mock(() => {});
    const { unmount } = render(
      createElement(SessionStartModal, { model: createModel({ onConfirm }) }),
    );

    fireEvent.click(screen.getByRole("button", { name: /start session/i }));

    expect(onConfirm).toHaveBeenCalledWith({
      runInBackground: false,
      startMode: "fresh",
      sourceSessionOptionValue: null,
    });

    expect(screen.getByRole("button", { name: /start session/i })).toBeTruthy();

    unmount();
  });

  test("Goal mode is off on open and submits the edited goal when the user turns it on", () => {
    const onConfirm = mock(() => {});
    const { unmount } = render(
      createElement(SessionStartModal, {
        model: createModel({
          onConfirm,
          goalMode: {
            defaultObjective: 'Implement task T-1 "Goals".',
            unavailableReason: null,
            generation: { kind: "unavailable", reason: "Set a default model." },
          },
        }),
      }),
    );
    const goalSwitch = screen.getByRole("switch", { name: "Goal mode" });
    expect(goalSwitch.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(goalSwitch);
    const goal = screen.getByRole("textbox", { name: "Goal" });
    expect(goal).toHaveProperty("value", 'Implement task T-1 "Goals".');
    fireEvent.change(goal, { target: { value: " " } });
    expect(screen.getByRole("alert").textContent).toBe("Enter a goal.");
    expect(screen.getByRole("button", { name: /start session/i })).toHaveProperty("disabled", true);

    fireEvent.change(goal, { target: { value: "Implement task T-1 with tests." } });
    fireEvent.click(screen.getByRole("button", { name: /start session/i }));
    expect(onConfirm).toHaveBeenCalledWith({
      runInBackground: false,
      startMode: "fresh",
      sourceSessionOptionValue: null,
      goalObjective: "Implement task T-1 with tests.",
    });
    unmount();
  });

  test("Goal mode hides the first message and starts without it", () => {
    const onConfirm = mock(() => {});
    const { unmount } = render(
      createElement(SessionStartModal, {
        model: createModel({
          onConfirm,
          kickoffPrompt: "Implement this task.",
          goalMode: {
            defaultObjective: 'Implement task T-1 "Goals".',
            unavailableReason: null,
            generation: { kind: "unavailable", reason: "Set a default model." },
          },
        }),
      }),
    );
    fireEvent.click(screen.getByRole("switch", { name: "Customize first message" }));
    fireEvent.change(screen.getByRole("textbox", { name: "First message" }), {
      target: { value: "Only fix the tests." },
    });

    fireEvent.click(screen.getByRole("switch", { name: "Goal mode" }));
    expect(screen.queryByRole("switch", { name: "Customize first message" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /start session/i }));
    expect(onConfirm).toHaveBeenCalledWith({
      runInBackground: false,
      startMode: "fresh",
      sourceSessionOptionValue: null,
      goalObjective: 'Implement task T-1 "Goals".',
    });
    unmount();
  });

  test("Generate goal replaces the goal text with the agent goal", async () => {
    let finish: (text: string) => void = () => {};
    const run = mock(() => new Promise<string>((resolve) => (finish = resolve)));
    const { unmount } = render(
      createElement(SessionStartModal, {
        model: createModel({
          goalMode: {
            defaultObjective: 'Implement task T-1 "Goals".',
            unavailableReason: null,
            generation: { kind: "available", run },
          },
        }),
      }),
    );
    fireEvent.click(screen.getByRole("switch", { name: "Goal mode" }));
    fireEvent.click(screen.getByRole("button", { name: "Generate goal" }));
    expect(screen.getByRole("button", { name: "Generating goal…" })).toHaveProperty(
      "disabled",
      true,
    );
    // A start now would send the old goal text, so Start waits for the generated goal.
    expect(screen.getByRole("button", { name: /start session/i })).toHaveProperty("disabled", true);
    await act(async () => finish("Task T-1 is done when its tests pass."));
    expect(screen.getByRole("button", { name: /start session/i })).toHaveProperty(
      "disabled",
      false,
    );
    expect(screen.getByRole("textbox", { name: "Goal" })).toHaveProperty(
      "value",
      "Task T-1 is done when its tests pass.",
    );
    expect(run).toHaveBeenCalledTimes(1);
    unmount();
  });

  test("Generate goal is off with the reason when the repository has no default model", () => {
    const { unmount } = render(
      createElement(SessionStartModal, {
        model: createModel({
          goalMode: {
            defaultObjective: "Implement it.",
            unavailableReason: null,
            generation: { kind: "unavailable", reason: "Set a default model." },
          },
        }),
      }),
    );
    fireEvent.click(screen.getByRole("switch", { name: "Goal mode" }));
    expect(screen.getByRole("button", { name: "Generate goal" })).toHaveProperty("disabled", true);
    expect(screen.getByText("Set a default model.")).toBeTruthy();
    unmount();
  });

  test("Goal mode stays off with the reason when the runtime has no goals", () => {
    const { unmount } = render(
      createElement(SessionStartModal, {
        model: createModel({
          goalMode: {
            defaultObjective: "Implement it.",
            unavailableReason: "Goals need OpenCode 2.2.1 or later. Run `opencode upgrade`.",
            generation: { kind: "unavailable", reason: "Set a default model." },
          },
        }),
      }),
    );
    expect(screen.getByRole("switch", { name: "Goal mode" })).toHaveProperty("disabled", true);
    expect(screen.getByText(/Goals need OpenCode 2.2.1 or later/)).toBeTruthy();
    unmount();
  });

  test("starts a reused session from its speed and submits the changed speed", async () => {
    const onConfirm = mock(() => {});
    const claudeModel = { runtimeKind: "claude" as const, providerId: "claude", modelId: "opus" };
    const source = {
      ...existingSessionOption("session-1"),
      selectedModel: { ...claudeModel, speed: "fast" },
    };
    const { unmount } = render(
      createElement(SessionStartModal, {
        model: createModel({
          selectedModelSelection: claudeModel,
          selectedRuntimeKind: "claude",
          modelPickerRuntimes: [
            {
              descriptor: CLAUDE_RUNTIME_DESCRIPTOR,
              isEnabledForFavorites: true,
              resource: {
                status: "ready",
                catalog: {
                  runtime: CLAUDE_RUNTIME_DESCRIPTOR,
                  models: [
                    {
                      id: "opus",
                      providerId: "claude",
                      providerName: "Claude",
                      modelId: "opus",
                      modelName: "Opus",
                      variants: [],
                      speedLevels: [{ id: "fast", label: "Fast" }],
                    },
                  ],
                  defaultModelsByProvider: {},
                },
              },
            },
          ],
          availableStartModes: ["fresh", "reuse"],
          selectedStartMode: "reuse",
          existingSessionOptions: [source],
          selectedSourceSessionValue: source.value,
          onConfirm,
        }),
      }),
    );

    const trigger = getFieldButton("session-start-model-picker-field");
    expect(trigger.textContent).toContain("Fast");
    expect(trigger.getAttribute("aria-disabled")).toBe("false");
    await act(async () => fireEvent.click(trigger));
    const speedSlider = screen.getByRole("slider", { name: "Speed" });
    expect(document.activeElement).toBe(speedSlider);
    await act(async () => fireEvent.keyDown(speedSlider, { key: "ArrowLeft" }));
    await act(async () => fireEvent.keyDown(speedSlider, { key: "Escape" }));
    fireEvent.click(screen.getByRole("button", { name: /start session/i }));

    expect(onConfirm).toHaveBeenCalledWith({
      runInBackground: false,
      startMode: "reuse",
      sourceSessionOptionValue: source.value,
      speed: "standard",
    });
    unmount();
  });

  test("makes the combined picker read-only and explains reuse mode from the keyboard", async () => {
    const onSelectModelPair = mock(() => {});
    const { unmount } = render(
      createElement(SessionStartModal, {
        model: createModel({
          availableStartModes: ["fresh", "reuse"],
          selectedStartMode: "reuse",
          existingSessionOptions: [existingSessionOption("session-1")],
          selectedSourceSessionValue: existingSessionOption("session-1").value,
          onSelectModelPair,
        }),
      }),
    );

    const sourceCombobox = getFieldButton("session-start-source-field");
    const modelPicker = getFieldButton("session-start-model-picker-field");

    expect(sourceCombobox.hasAttribute("disabled")).toBe(false);
    expect(modelPicker.hasAttribute("disabled")).toBe(false);
    expect(modelPicker.getAttribute("aria-disabled")).toBe("true");
    const reasonId = modelPicker.getAttribute("aria-describedby");
    expect(reasonId).not.toBeNull();
    expect(document.getElementById(reasonId ?? "")?.textContent).toBe(
      "Reuse mode keeps the source session runtime and model.",
    );

    await act(async () => {
      modelPicker.focus();
    });
    expect(document.activeElement).toBe(modelPicker);
    await act(async () => {
      fireEvent.keyDown(modelPicker, { key: "Enter" });
      fireEvent.keyUp(modelPicker, { key: "Enter" });
      fireEvent.keyDown(modelPicker, { key: " " });
      fireEvent.keyUp(modelPicker, { key: " " });
    });

    expect(screen.queryByPlaceholderText("Search models...")).toBeNull();
    expect(onSelectModelPair).not.toHaveBeenCalled();

    unmount();
  });

  test("allows reuse confirm while catalog is loading", () => {
    const onConfirm = mock(() => {});
    const { unmount } = render(
      createElement(SessionStartModal, {
        model: createModel({
          isSelectionCatalogLoading: true,
          selectedModelSelection: null,
          availableStartModes: ["fresh", "reuse"],
          selectedStartMode: "reuse",
          existingSessionOptions: [existingSessionOption("session-1")],
          selectedSourceSessionValue: existingSessionOption("session-1").value,
          onConfirm,
        }),
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: /start session/i }));

    expect(onConfirm).toHaveBeenCalledWith({
      runInBackground: false,
      startMode: "reuse",
      sourceSessionOptionValue: existingSessionOption("session-1").value,
    });

    unmount();
  });

  test.each([
    { startMode: "fresh", profiles: "empty", supportsProfiles: true, blocked: true },
    { startMode: "fork", profiles: "empty", supportsProfiles: true, blocked: true },
    { startMode: "reuse", profiles: "empty", supportsProfiles: true, blocked: false },
    { startMode: "fresh", profiles: "unknown", supportsProfiles: true, blocked: false },
    { startMode: "fresh", profiles: "empty", supportsProfiles: false, blocked: false },
    { startMode: "fresh", profiles: "unselectable", supportsProfiles: true, blocked: false },
  ] as const)(
    "checks $startMode confirmation with $profiles profiles and profile support $supportsProfiles",
    ({ startMode, profiles, supportsProfiles, blocked }) => {
      const onConfirm = mock(() => {});
      const source = existingSessionOption("session-1");
      const runtime = createModel().modelPickerRuntimes[0];
      if (runtime?.resource.status !== "ready") throw new Error("Expected a ready runtime fixture");
      const catalog = { ...runtime.resource.catalog };
      if (profiles === "empty") catalog.profiles = [];
      if (profiles === "unselectable") {
        catalog.profiles = [
          { name: "hidden", mode: "primary", hidden: true },
          { name: "helper", mode: "subagent", hidden: false },
        ];
      }
      const view = render(
        <SessionStartModal
          model={createModel({
            availableStartModes: ["fresh", "reuse", "fork"],
            selectedStartMode: startMode,
            existingSessionOptions: [source],
            selectedSourceSessionValue: source.value,
            selectedModelSelection: {
              runtimeKind: "opencode",
              providerId: "openai",
              modelId: "gpt-5.4",
            },
            modelPickerRuntimes: [{ ...runtime, resource: { status: "ready", catalog } }],
            runtimeProfileOptions: [],
            supportsProfiles,
            onConfirm,
          })}
        />,
      );

      try {
        if (supportsProfiles && startMode !== "reuse") {
          expect(screen.getByText("No agents are available for this runtime.")).toBeTruthy();
        }
        const confirmButton = screen.getByRole<HTMLButtonElement>("button", {
          name: "Start session",
        });
        const backgroundButton = screen.getByRole<HTMLButtonElement>("button", {
          name: "Run in background",
        });
        expect(confirmButton.disabled).toBe(blocked);
        expect(backgroundButton.disabled).toBe(blocked);
        fireEvent.click(confirmButton);
        fireEvent.click(backgroundButton);
        const form = confirmButton.closest("form");
        if (!form) throw new Error("Expected the session start form");
        fireEvent.submit(form);
        expect(onConfirm).toHaveBeenCalledTimes(blocked ? 0 : 3);
      } finally {
        view.unmount();
      }
    },
  );

  test.each([
    ["models", { isSelectionCatalogLoading: true, modelPickerRuntimes: [] }],
    [
      "runtimes",
      {
        isRuntimeDefinitionsLoading: true,
        modelPickerRuntimes: [],
        selectedModelSelection: null,
        selectedRuntimeKind: null,
      },
    ],
    ["settings", { hasRuntimeSettingsSnapshot: false, isRuntimeSettingsLoading: true }],
    ["first message", { isKickoffPromptLoading: true }],
  ] satisfies [string, Partial<SessionStartModalModel>][])(
    "opens session choices immediately while %s load and blocks starting",
    (_read, pending) => {
      const onConfirm = mock(() => {});
      const view = render(
        createElement(SessionStartModal, { model: createModel({ ...pending, onConfirm }) }),
      );
      try {
        expect(screen.getByRole("dialog").hasAttribute("aria-busy")).toBe(false);
        expect(screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(false);
        const start = screen.getByRole("button", { name: /^Start session$/i });
        expect(start.hasAttribute("disabled")).toBe(true);
        fireEvent.click(start);
        const form = start.closest("form");
        if (!form) throw new Error("Expected the session start form");
        fireEvent.submit(form);
        expect(onConfirm).not.toHaveBeenCalled();
        expect(getFieldButton("session-start-model-picker-field")).toBeTruthy();
      } finally {
        view.unmount();
      }
    },
  );

  test("an open model picker reports no runtimes only after the first runtime reads end", () => {
    const modal = (pending: boolean) => (
      <RuntimeDefinitionsContext
        value={createRuntimeDefinitionsContextValue({ isLoadingRuntimeDefinitions: pending })}
      >
        <SessionStartModal
          model={createModel({
            isRuntimeDefinitionsLoading: pending,
            modelPickerRuntimes: [],
            selectedModelSelection: null,
            selectedRuntimeKind: null,
          })}
        />
      </RuntimeDefinitionsContext>
    );
    const view = render(modal(true));
    fireEvent.click(getFieldButton("session-start-model-picker-field"));
    expect(screen.getByRole("textbox", { name: "Search models" })).toBeTruthy();
    expect(screen.queryByText("No agent runtimes are available.")).toBeNull();
    expect(document.querySelector(".animate-spin, .animate-pulse, [aria-busy='true']")).toBeNull();

    view.rerender(modal(false));
    expect(screen.getByText("No agent runtimes are available.")).toBeTruthy();
    view.unmount();
  });

  test("keeps reuse trigger read-only for OpenCode even while catalog is loading", () => {
    const { unmount } = render(
      createElement(SessionStartModal, {
        model: createModel({
          isSelectionCatalogLoading: true,
          selectedModelSelection: null,
          availableStartModes: ["fresh", "reuse"],
          selectedStartMode: "reuse",
          existingSessionOptions: [existingSessionOption("session-1")],
          selectedSourceSessionValue: existingSessionOption("session-1").value,
        }),
      }),
    );

    const trigger = getFieldButton("session-start-model-picker-field");
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByText("No profiles are available for this runtime.")).toBeNull();

    unmount();
  });

  test("shows catalog load errors and blocks fresh-session confirm", () => {
    const { unmount } = render(
      createElement(SessionStartModal, {
        model: createModel({
          selectionCatalogError: "Claude auth failed",
          selectedModelSelection: null,
          variantOptions: [],
        }),
      }),
    );

    expect(screen.getByRole("button", { name: /start session/i }).hasAttribute("disabled")).toBe(
      true,
    );

    unmount();
  });

  test("explains a missing configured target branch and blocks session start", () => {
    const { unmount } = render(
      createElement(SessionStartModal, {
        model: createModel({
          showTargetBranchSelector: true,
          targetBranchOptions: [{ value: "refs/heads/main", label: "main" }],
          selectedTargetBranch: "",
          targetBranchError:
            "Target branch origin/main does not exist in this repository. Choose another target branch.",
        }),
      }),
    );

    expect(screen.getByRole("alert").textContent).toBe(
      "Target branch origin/main does not exist in this repository. Choose another target branch.",
    );
    expect(screen.getByRole("button", { name: /start session/i }).hasAttribute("disabled")).toBe(
      true,
    );

    unmount();
  });

  test("a checkout read blocks Start without a row, and its failure shows as an error", () => {
    const view = render(<SessionStartModal model={createModel({ checkoutPending: true })} />);
    const start = () => screen.getByRole<HTMLButtonElement>("button", { name: "Start session" });
    try {
      expect(start().disabled).toBe(true);
      expect(screen.queryByText("Loading checkout settings…")).toBeNull();
      view.rerender(
        <SessionStartModal model={createModel({ checkoutError: "Cannot read the repository." })} />,
      );
      expect(start().disabled).toBe(true);
      expect(screen.getByRole("alert").textContent).toBe("Cannot read the repository.");
    } finally {
      view.unmount();
    }
  });

  test("waits for a runner choice and announces status without repeating it in the menu", async () => {
    const { list, remote } = testTwoRunnerWorkspace();
    const targets = runnersForDisplay(list);
    const select = mock();
    const runnerChoice = {
      ...testRunnerChoice(),
      list: targets,
      options: targets.runners,
      runner: undefined,
      runnerId: null,
      showRunner: true,
      ready: false,
      reason: runnerBlockReason(list, null),
      select,
    };
    const view = render(<SessionStartModal model={createModel({ runnerChoice })} />);
    try {
      expect(screen.queryByRole("status")).toBeNull();
      expect(screen.getByRole("button", { name: /start session/i }).hasAttribute("disabled")).toBe(
        true,
      );
      fireEvent.click(screen.getByRole("button", { name: "Runner" }));
      const option = await screen.findByRole("option", { name: "Studio Online" });
      expect(option.textContent).toBe("Studio");
      fireEvent.click(option);
      expect(select).toHaveBeenCalledWith(remote.runnerId);
    } finally {
      view.unmount();
    }
  });

  test("keeps MCP open without showing the previous runner's servers while the new list loads", async () => {
    const { remote } = testTwoRunnerWorkspace();
    const pending = Promise.withResolvers<void>();
    const connection = createTestClientConnection({
      client: {
        sessionMcpOptions: async ({ runnerId, runtimeKind }) => {
          const local = runnerId === TEST_RUNNER_ID;
          if (!local) await pending.promise;
          return {
            runtimeKind,
            workingDirectory: "/repo",
            note: null,
            servers: [
              {
                name: local ? "local" : "remote",
                defaultEnabled: true,
                lockedReason: null,
                settingsAction: null,
              },
            ],
          };
        },
      },
    });
    const modal = (runnerId: string) => (
      <QueryProvider connection={connection}>
        <MemoryRouter>
          <SessionStartModal
            model={createModel({
              taskId: "task",
              role: "build",
              workspace: { ...testWorkspaceCheckout(), runnerId },
            })}
          />
        </MemoryRouter>
      </QueryProvider>
    );
    const view = renderWithoutConnection(modal(TEST_RUNNER_ID));
    try {
      const field = await screen.findByRole("button", { name: /MCP servers 1 of 1/ });
      fireEvent.click(field);
      await screen.findByRole("switch", { name: "Toggle MCP server local" });
      view.rerender(modal(remote.runnerId));
      expect(field.isConnected).toBe(true);
      expect(field.getAttribute("aria-expanded")).toBe("true");
      expect(screen.queryByRole("switch", { name: "Toggle MCP server local" })).toBeNull();
      expect(screen.getByRole("button", { name: "Start session" }).hasAttribute("disabled")).toBe(
        false,
      );
      await act(async () => pending.resolve());
      await screen.findByRole("switch", { name: "Toggle MCP server remote" });
    } finally {
      view.unmount();
      await connection.dispose();
    }
  });

  test("names a runner that the user cannot change beside the title, without a field", () => {
    const { list, remote } = testTwoRunnerWorkspace();
    const { runners } = runnersForDisplay(list);
    const runner = runners.find((row) => row.runnerId === remote.runnerId);
    const view = render(
      <SessionStartModal
        model={createModel({
          runnerChoice: {
            ...testRunnerChoice(),
            runnerId: remote.runnerId,
            runner,
            options: runners,
            showRunner: true,
            locked: true,
          },
        })}
      />,
    );
    try {
      const title = screen.getByRole("heading", { name: "Start Builder session" });
      expect(title.parentElement?.textContent).toContain(remote.displayName);
      expect(screen.queryByRole("button", { name: "Runner" })).toBeNull();
      expect(screen.getByText("Runtime and model")).toBeDefined();
    } finally {
      view.unmount();
    }
  });

  test("keeps the runner and explains how to restore a launch", () => {
    const target = testRunnerChoice();
    const view = render(
      <SessionStartModal
        model={createModel({
          runnerChoice: {
            ...target,
            showRunner: true,
            ready: false,
            reason: "Runner offline. Reconnect Studio.",
          },
        })}
      />,
    );
    try {
      expect(screen.getByText("Runner offline. Reconnect Studio.")).toBeDefined();
      expect(screen.queryByText("Runtime and model")).toBeNull();
      view.rerender(
        <SessionStartModal
          model={createModel({
            runnerChoice: target,
            modelPickerRuntimes: [],
            selectedRuntimeKind: null,
            selectedModelSelection: null,
          })}
        />,
      );
      expect(
        screen.getByText("No runtime is available. Enable a runtime profile in Settings."),
      ).toBeDefined();
      expect(screen.queryByText("Loading…")).toBeNull();
      expect(screen.getByRole("button", { name: "Start session" }).hasAttribute("disabled")).toBe(
        true,
      );
    } finally {
      view.unmount();
    }
  });

  test("shows runtime-definition errors with a retry and blocks session start", () => {
    const onRetryRuntimeDefinitions = mock(() => {});
    const { unmount } = render(
      createElement(SessionStartModal, {
        model: createModel({
          runtimeDefinitionsError: "Runtime definitions failed",
          modelPickerRuntimes: [],
          selectedModelSelection: null,
          selectedRuntimeKind: null,
          onRetryRuntimeDefinitions,
        }),
      }),
    );

    expect(screen.getByRole("alert").textContent).toContain(
      "Could not load runtimes: Runtime definitions failed",
    );
    expect(screen.queryByText("No agent runtimes are available.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetryRuntimeDefinitions).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /start session/i }).hasAttribute("disabled")).toBe(
      true,
    );
    unmount();
  });

  test("retries a settings-only startup failure through the settings query", async () => {
    let settingsAttempts = 0;
    const runtimeDefinitionsList = mock(async () => [OPENCODE_RUNTIME_DESCRIPTOR]);
    const workspaceGetSettingsSnapshot = mock(async () => {
      settingsAttempts += 1;
      if (settingsAttempts === 1) {
        throw new Error("Settings unavailable");
      }
      return createSettingsSnapshotFixture();
    });
    const connection = createTestClientConnection({
      client: { runtimeDefinitionsList, workspaceGetSettingsSnapshot },
    });

    const { unmount } = render(
      <QueryProvider connection={connection}>
        <AppRuntimeProvider
          loadRepoRuntimeCatalog={async () => {
            throw new Error("catalog loader not configured");
          }}
          loadRepoRuntimeFileSearch={async () => []}
        >
          <ProviderBackedSessionStartModal />
        </AppRuntimeProvider>
      </QueryProvider>,
    );

    try {
      await waitFor(() => {
        expect(screen.getByRole("alert").textContent).toContain(
          "Runtime settings unavailable: Settings unavailable",
        );
      });
      expect(screen.queryByText(/Runtime definitions unavailable/)).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: /Select model, OpenCode, Builder, GPT-5\.4/ }),
        ).toBeTruthy();
      });
      expect(settingsAttempts).toBe(2);
      expect(runtimeDefinitionsList).toHaveBeenCalledTimes(1);
    } finally {
      unmount();
      await connection.dispose();
    }
  });

  test("hides the runtime profile selector when the runtime manages profiles", () => {
    const { unmount } = render(
      createElement(SessionStartModal, {
        model: createModel({
          supportsProfiles: false,
          selectedModelSelection: {
            providerId: "openai",
            modelId: "gpt-5.4",
            variant: "default",
          },
          runtimeProfileOptions: [],
        }),
      }),
    );

    expect(screen.queryByTestId("session-start-runtime-profile-field")).toBeNull();
    expect(screen.getByTestId("session-start-model-picker-field")).toBeTruthy();

    unmount();
  });

  test("hides options until a model is selected", async () => {
    const { unmount } = render(
      createElement(SessionStartModal, {
        model: createModel({ selectedModelSelection: null }),
      }),
    );

    const modelPicker = getFieldButton("session-start-model-picker-field");
    expect(modelPicker.hasAttribute("disabled")).toBe(false);
    await act(async () => fireEvent.click(modelPicker));
    expect(screen.queryByLabelText("Model options")).toBeNull();

    unmount();
  });

  test("keeps existing-session selection visible and unified model picker enabled in fork mode", () => {
    const { unmount } = render(
      createElement(SessionStartModal, {
        model: createModel({
          availableStartModes: ["reuse", "fork"],
          selectedStartMode: "fork",
          existingSessionOptions: [existingSessionOption("session-1")],
          selectedSourceSessionValue: existingSessionOption("session-1").value,
        }),
      }),
    );

    expect(screen.getByText("Session mode")).toBeTruthy();
    expect(screen.getByRole("button", { name: /reuse existing/i, pressed: false })).toBeDefined();
    expect(screen.getByRole("button", { name: /fork existing/i, pressed: true })).toBeDefined();
    expect(screen.getByText("Existing session")).toBeTruthy();

    const sourceCombobox = getFieldButton("session-start-source-field");
    const modelPicker = getFieldButton("session-start-model-picker-field");

    expect(sourceCombobox.hasAttribute("disabled")).toBe(false);
    expect(modelPicker.hasAttribute("disabled")).toBe(false);
    expect(modelPicker.getAttribute("aria-disabled")).toBe("false");

    unmount();
  });
});

describe("kickoff customization", () => {
  test("Enter adds a line to the first message without starting a session", () => {
    const connection = createTestClientConnection({
      host: createTestHostConnection({
        hasCapability: (name) => name === REMOTE_SUBAGENTS_CAPABILITY,
      }),
    });
    seedTestRunner(connection.queryClient);
    const onConfirm = mock(() => {});
    const model = createModel({
      workspace: { runnerId: TEST_RUNNER_ID, workspaceId: "workspace", repoPath: "/repo" },
      kickoffPrompt: "Review this",
      onConfirm,
    });
    const view = renderWithoutConnection(
      <QueryProvider connection={connection}>
        <MemoryRouter>
          <SessionStartModal model={model} />
        </MemoryRouter>
      </QueryProvider>,
    );
    try {
      fireEvent.click(screen.getByRole("switch", { name: "Customize first message" }));
      const field = screen.getByRole("combobox", { name: "First message" });
      field.focus();
      const selection = window.getSelection()!;
      selection.selectAllChildren(field);
      selection.collapseToEnd();
      fireEvent.keyDown(field, { key: "Enter" });
      expect(onConfirm).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Start session" }));
      expect(onConfirm).toHaveBeenCalledWith(
        expect.objectContaining({ kickoffPrompt: "Review this\n" }),
      );
    } finally {
      view.unmount();
      connection.dispose();
    }
  });

  test.each([undefined, " \n "])("hides customization for absent prompt %j", (kickoffPrompt) => {
    const view = render(<SessionStartModal model={createModel({ kickoffPrompt })} />);
    expect(screen.queryByRole("switch", { name: "Customize first message" })).toBeNull();
    view.unmount();
  });
  test("keeps edits across toggles and defaults, validates both buttons, resets for a new request", async () => {
    const onConfirm = mock(() => {});
    const model = createModel({ requestId: "one", kickoffPrompt: "Default\ntext", onConfirm });
    const view = render(<SessionStartModal model={model} />);
    const toggle = () =>
      fireEvent.click(screen.getByRole("switch", { name: "Customize first message" }));
    expect(screen.queryByLabelText("First message")).toBeNull();
    toggle();
    expect(screen.getByLabelText<HTMLTextAreaElement>("First message").value).toBe("Default\ntext");
    fireEvent.change(screen.getByLabelText("First message"), {
      target: { value: "  Edited\ntext " },
    });
    toggle();
    toggle();
    view.rerender(<SessionStartModal model={{ ...model, kickoffPrompt: "New default" }} />);
    expect(screen.getByLabelText<HTMLTextAreaElement>("First message").value).toBe(
      "  Edited\ntext ",
    );
    fireEvent.click(screen.getByRole("button", { name: "Run in background" }));
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ kickoffPrompt: "  Edited\ntext ", runInBackground: true }),
    );
    fireEvent.change(screen.getByLabelText("First message"), { target: { value: " \n" } });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start session" }).disabled).toBe(
      true,
    );
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Run in background" }).disabled,
    ).toBe(true);
    view.rerender(<SessionStartModal model={{ ...model, requestId: "two" }} />);
    // The field closes before it leaves the page.
    await waitFor(() => expect(screen.queryByLabelText("First message") === null).toBe(true));
    toggle();
    expect(screen.getByLabelText<HTMLTextAreaElement>("First message").value).toBe("Default\ntext");
    view.unmount();
  });
});
