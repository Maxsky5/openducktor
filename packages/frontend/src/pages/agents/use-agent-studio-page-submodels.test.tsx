import { buildWorkflowRail } from "@openducktor/frontend-core/tasks/presentation/workflow-rail";
import { createTaskCardFixture } from "@/test-utils/shared-test-fixtures";
import { describe, expect, mock, test } from "bun:test";
import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { createHookHarness as createSharedHookHarness } from "./agent-studio-test-utils";
import { useAgentStudioHeaderModel } from "./use-agent-studio-page-submodels";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

type HookArgs = Parameters<typeof useAgentStudioHeaderModel>[0];

const specSessionSelectorValue = agentSessionIdentityKey({
  runnerId: TEST_RUNNER_ID,
  externalSessionId: "session-1",
  runtimeKind: "opencode",
  workingDirectory: "/repo/worktree",
});

const createHookArgs = (overrides: Partial<HookArgs> = {}): HookArgs => ({
  selectedTask: createTaskCardFixture({ title: "Task 1" }),
  onOpenTaskDetails: mock(() => {}),
  selectedRole: "spec",
  sessionsForTaskLength: 1,
  agentStudioReady: true,
  isStarting: false,
  onWorkflowStepSelect: mock(() => {}),
  onSessionSelectionChange: mock(() => {}),
  onPrepareMessageFirstSession: mock(() => {}),
  onQuickAction: mock(() => {}),
  workflow: {
    workflowRail: buildWorkflowRail(createTaskCardFixture({ id: "task-1" }), (role) =>
      role === "spec"
        ? { session: specSessionSelectorValue, liveSession: "running", waitingOnBackground: false }
        : { session: null, liveSession: "none", waitingOnBackground: false },
    ),
    sessionSelectorAutofocusByValue: { [specSessionSelectorValue]: true },
    sessionSelectorValue: specSessionSelectorValue,
    sessionSelectorGroups: [
      {
        label: "Spec",
        options: [{ value: specSessionSelectorValue, label: "Spec session" }],
      },
    ],
    sessionCreateOptions: [],
    quickActions: [],
    primaryQuickAction: null,
    gitConflictQuickAction: null,
    selectedRoleAvailable: true,
    selectedRoleReadOnlyReason: null,
  },
  ...overrides,
});

const createHookHarness = (initialProps: HookArgs) =>
  createSharedHookHarness(useAgentStudioHeaderModel, initialProps);

describe("useAgentStudioHeaderModel", () => {
  test("builds workflow header state from the workflow adapter context", async () => {
    const onPrepareMessageFirstSession = mock(() => {});
    const onQuickAction = mock(() => {});
    const sessionCreateOption = {
      id: "build:build_implementation_start:message_first",
      role: "build" as const,
      launchActionId: "build_implementation_start" as const,
      label: "Prepare Builder session",
      description: "Open a Builder composer without sending a kickoff.",
    };
    const quickAction = {
      kind: "session_start" as const,
      id: "quick:build_implementation_start",
      role: "build" as const,
      launchActionId: "build_implementation_start" as const,
      label: "Start Implementation",
      description: "Open the start-session flow for Builder implementation work.",
      postStartAction: "kickoff" as const,
      disabled: false,
    };
    const harness = createHookHarness(
      createHookArgs({
        onPrepareMessageFirstSession,
        onQuickAction,
        workflow: {
          ...createHookArgs().workflow,
          sessionCreateOptions: [sessionCreateOption],
          quickActions: [quickAction],
          primaryQuickAction: quickAction,
        },
      }),
    );

    await harness.mount();

    const model = harness.getLatest();
    expect(model.taskTitle).toBe("Task 1");
    expect(model.selectedRole).toBe("spec");
    expect(model.workflowSteps[0]?.sessionValue).toBe(specSessionSelectorValue);
    expect(model.sessionSelector.disabled).toBe(false);
    expect(model.sessionSelector.shouldAutofocusComposerForValue(specSessionSelectorValue)).toBe(
      true,
    );
    expect(model.sessionCreateOptions).toEqual([sessionCreateOption]);
    expect(model.quickActions).toEqual([quickAction]);
    expect(model.primaryQuickAction).toEqual(quickAction);

    model.onPrepareMessageFirstSession(sessionCreateOption);
    model.onQuickAction(quickAction);

    expect(onPrepareMessageFirstSession).toHaveBeenCalledWith(sessionCreateOption);
    expect(onQuickAction).toHaveBeenCalledWith(quickAction);

    await harness.unmount();
  });
});
