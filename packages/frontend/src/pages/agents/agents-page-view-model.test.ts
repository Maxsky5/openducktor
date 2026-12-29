import { agentSessionIdentityKey } from "@openducktor/frontend-core/lib/agent-session-identity";
import { buildWorkflowRail } from "@openducktor/frontend-core/tasks/presentation/workflow-rail";
import { describe, expect, mock, test } from "bun:test";
import { Sparkles } from "lucide-react";
import { toAgentSessionSummary } from "@openducktor/frontend-core/sessions/agent-sessions-store";
import {
  createAgentSessionFixture,
  createTaskCardFixture,
} from "@/test-utils/shared-test-fixtures";
import { buildAgentStudioHeaderModel, buildRoleLabelByRole } from "./agents-page-view-model";

describe("agents-page-view-model", () => {
  test("buildRoleLabelByRole uses only the declared labels", () => {
    const labels = buildRoleLabelByRole([
      { role: "spec", label: "Specification", icon: Sparkles },
      { role: "build", label: "Builder", icon: Sparkles },
    ]);

    expect(labels.spec).toBe("Specification");
    expect(labels.build).toBe("Builder");
    expect(labels.planner).toBeUndefined();
    expect(labels.qa).toBeUndefined();
  });

  test("buildAgentStudioHeaderModel keeps selector and workflow contracts", () => {
    const onWorkflowStepSelect = mock(() => {});
    const onSessionSelectionChange = mock(() => {});
    const onPrepareMessageFirstSession = mock(() => {});
    const onQuickAction = mock(() => {});
    const task = createTaskCardFixture({ id: "task-1" });
    const activeSession = createAgentSessionFixture({
      externalSessionId: "external-1",
      sessionAssociation: {
        kind: "workflow",
        workspaceId: "workspace-1",
        taskId: "task-1",
        role: "spec",
      },
    });
    const activeSessionSummary = toAgentSessionSummary(activeSession);

    const model = buildAgentStudioHeaderModel({
      selectedTask: task,
      onOpenTaskDetails: mock(() => {}),
      workflowRail: buildWorkflowRail(task, (role) =>
        role === "spec"
          ? {
              session: agentSessionIdentityKey(activeSessionSummary),
              liveSession: "waiting_input",
              waitingOnBackground: false,
            }
          : { session: null, liveSession: "none", waitingOnBackground: false },
      ),
      selectedRole: "spec",
      onWorkflowStepSelect,
      onSessionSelectionChange,
      sessionSelectorAutofocusByValue: {
        [activeSession.externalSessionId]: false,
      },
      sessionSelectorValue: activeSession.externalSessionId,
      sessionSelectorGroups: [
        {
          label: "Recent",
          options: [{ value: activeSession.externalSessionId, label: "Spec session" }],
        },
      ],
      agentStudioReady: false,
      sessionsForTaskLength: 0,
      sessionCreateOptions: [],
      onPrepareMessageFirstSession,
      quickActions: [],
      primaryQuickAction: null,
      onQuickAction,
      isStarting: true,
    });

    expect(model.workflowSteps.map(({ id, label, role }) => ({ id, label, role }))).toEqual([
      { id: "specification", label: "Spec", role: "spec" },
      { id: "planning", label: "Planner", role: "planner" },
      { id: "implementation", label: "Builder", role: "build" },
      { id: "quality-review", label: "QA", role: "qa" },
    ]);
    expect(model.workflowSteps[0]?.sessionValue).toContain(activeSession.externalSessionId);
    expect(model.workflowSteps[0]?.hint).toBe("Session is waiting for input");
    expect(model.workflowSteps[0]?.attentionVariant).toBe("session_waiting_input");
    expect(model.onOpenTaskDetails).toBeInstanceOf(Function);
    expect(model.sessionSelector.disabled).toBe(true);
    expect(
      model.sessionSelector.shouldAutofocusComposerForValue(activeSession.externalSessionId),
    ).toBe(false);

    model.sessionSelector.onValueChange("session-next");
    expect(onSessionSelectionChange).toHaveBeenCalledWith("session-next");
  });

  test("buildAgentStudioHeaderModel clears task details action when no task is selected", () => {
    const model = buildAgentStudioHeaderModel({
      selectedTask: null,
      onOpenTaskDetails: mock(() => {}),
      workflowRail: [],
      selectedRole: null,
      onWorkflowStepSelect: mock(() => {}),
      onSessionSelectionChange: mock(() => {}),
      sessionSelectorAutofocusByValue: {},
      sessionSelectorValue: "",
      sessionSelectorGroups: [],
      agentStudioReady: true,
      sessionsForTaskLength: 0,
      sessionCreateOptions: [],
      onPrepareMessageFirstSession: mock(() => {}),
      quickActions: [],
      primaryQuickAction: null,
      onQuickAction: mock(() => {}),
      isStarting: false,
    });

    expect(model.taskTitle).toBeNull();
    expect(model.onOpenTaskDetails).toBeNull();
  });
});
