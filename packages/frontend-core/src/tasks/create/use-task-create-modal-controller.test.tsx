import { TEST_RUNNER_ID, seedTestRunner } from "../../test-support/runner-fixture";
import { workspaceWorkflows, type WorkspaceWorkflows } from "../../queries/workflows";
import {
  builtinWorkflowCatalogFixture,
  builtinWorkflowDescriptor,
  builtinWorkspaceWorkflowFixture,
} from "../../test-support/workflow-fixtures";
import {
  compileWorkflowCatalog,
  createTaskWorkflow,
  specPlanBuildWorkflow,
  taskWorkflowDescriptor,
} from "@openducktor/workflows";
import {
  createReviewTaskWorkflow,
  reviewTaskDefinition,
  reviewTaskPromptTemplates,
  reviewTaskRoles,
} from "@openducktor/workflows/test-support";
import "../../test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
import type { TaskCreateInput } from "@openducktor/contracts";
import { HostInvokeError, type HostClient } from "@openducktor/host-client";
import { RemoteConnectionError } from "@openducktor/host-client/remote";
import { act, waitFor } from "@testing-library/react";
import { createTaskCardFixture } from "../../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import type { TaskCreateWorkspace, TasksStateContextValue } from "../../types/state-slices";
import {
  activeWorkspace,
  createDocumentState,
  otherWorkspace,
  renderController,
  specSavedAt,
} from "./use-task-create-modal-controller.test-harness";

const stagedAssetId = "550e8400-e29b-41d4-a716-446655440000";
/** A host client that stages one image, and a reader of the asset IDs of a description. */
const stagedImageHost = () => ({
  taskAssetStage: mock(async () => ({
    assetId: stagedAssetId,
    scope: "description" as const,
    originalName: "diagram.png",
    verifiedMediaType: "image/png" as const,
    byteSize: 3,
  })),
  taskAssetDiscardStaged: mock(async () => {}),
});
const readStagedAssetIds = (markdown: string) =>
  new Set(markdown.includes(stagedAssetId) ? [stagedAssetId] : []);
/** Stages the image and references it in the description. */
const stageReferencedImage = async (
  harness: ReturnType<typeof renderController>,
): Promise<void> => {
  await act(async () => {
    await harness
      .getController()
      .stageDescriptionImage({ name: "diagram.png", type: "image/png", size: 3 });
  });
  act(() =>
    harness
      .getController()
      .updateState({ description: `![Diagram](odt-asset://${stagedAssetId})` }),
  );
};

/** A repository that enables the built-in workflow, its default, and a custom review workflow. */
const twoWorkflowWorkspace = (repositoryReview = false): WorkspaceWorkflows => {
  const review = createReviewTaskWorkflow();
  const reviewDescriptor = taskWorkflowDescriptor(review);
  const catalog = compileWorkflowCatalog({
    ...structuredClone(builtinWorkflowCatalogFixture),
    roles: [...structuredClone(builtinWorkflowCatalogFixture.roles), ...reviewTaskRoles],
    workflows: [
      structuredClone(builtinWorkflowDescriptor),
      repositoryReview
        ? {
            ...reviewDescriptor,
            origin: {
              kind: "repository" as const,
              workspaceId: "workspace-1",
              authoredWorkflowId: review.reference.id,
            },
          }
        : reviewDescriptor,
    ],
  });
  return workspaceWorkflows(catalog, {
    ...structuredClone(builtinWorkspaceWorkflowFixture),
    workflows: [specPlanBuildWorkflow.reference, review.reference],
    newTaskWorkflows: [specPlanBuildWorkflow.reference, review.reference],
  });
};

describe("useTaskCreateModalController workflow choice", () => {
  test("requires a fresh checkout choice for repository workflows without assigning the task", async () => {
    const runnerId = TEST_RUNNER_ID;
    const source = { runnerId, revision: "reviewed-file-and-roles" };
    const review = createReviewTaskWorkflow();
    const descriptor = {
      ...taskWorkflowDescriptor(review),
      origin: {
        kind: "repository" as const,
        authoredWorkflowId: "review",
        workspaceId: activeWorkspace.workspaceId,
      },
    };
    const context = twoWorkflowWorkspace().context;
    const createTask = mock<TasksStateContextValue["createTask"]>(async () => {});
    createTask.mockRejectedValueOnce(new Error("Save failed"));
    const get = mock<HostClient["workspaceWorkflowGet"]>(async (scope) =>
      scope.targetRunnerId === runnerId
        ? { ...context, repositorySources: { review: source } }
        : structuredClone(builtinWorkspaceWorkflowFixture),
    );
    const connection = createTestClientConnection({
      client: {
        workspaceWorkflowGet: get,
        workflowCatalogGet: async () => ({
          ...structuredClone(builtinWorkflowCatalogFixture),
          roles: [...structuredClone(builtinWorkflowCatalogFixture.roles), ...reviewTaskRoles],
          workflows: [structuredClone(builtinWorkflowDescriptor), descriptor],
        }),
      },
    });
    seedTestRunner(connection.queryClient);
    connection.runnerSelection.select(activeWorkspace.workspaceId, runnerId);
    const harness = renderController({ connection, createTask, offerWorkflowChoice: true });
    try {
      const sources = harness.getController().workflowSources!;
      expect(sources.runnerId).toBeNull();
      expect(sources.options.map(({ value }) => value)).toEqual([sources.value, runnerId]);
      expect(harness.getController().workflowRead.workflowChoices).toHaveLength(1);
      act(() => harness.getController().workflowSources?.select(runnerId));
      await waitFor(() =>
        expect(harness.getController().workflowRead.workflowChoices).toHaveLength(2),
      );
      expect(get).toHaveBeenCalledWith({
        workspaceId: activeWorkspace.workspaceId,
        targetRunnerId: runnerId,
      });
      act(() => harness.getController().workflowSources?.select(sources.value));
      expect(harness.getController().workflowSources?.runnerId).toBeNull();
      expect(harness.getController().workflowRead.workflowChoices).toHaveLength(1);
      act(() => harness.getController().workflowSources?.select(runnerId));
      await waitFor(() =>
        expect(harness.getController().workflowRead.workflowChoices).toHaveLength(2),
      );
      act(() => harness.getController().selectCreateIssueType("bug"));
      act(() => harness.getController().selectWorkflow("review"));
      act(() => harness.getController().updateState({ title: "My task" }));
      await act(async () => {
        await harness.getController().submit();
      });
      const input = createTask.mock.calls[0]?.[1];
      expect(input).toMatchObject({ workflowId: "review", repositorySource: source });
      expect(input).not.toHaveProperty("runnerId");
      // The failed draft opens again with the runner that offers its workflow.
      act(() => harness.setOpen(true));
      expect(harness.getController().workflowSources?.runnerId).toBe(runnerId);
      await waitFor(() =>
        expect(harness.getController().workflowRead.workflowChoices).toHaveLength(2),
      );
      await act(async () => {
        await harness.getController().submit();
      });
      expect(createTask.mock.calls[1]?.[1]).toMatchObject({
        workflowId: "review",
        repositorySource: source,
      });
    } finally {
      harness.unmount();
      await connection.dispose();
    }
  });
  test("offers the types of every workflow, then the workflows that take the picked type", async () => {
    const createTask = mock(async () => {});
    const harness = renderController({
      createTask,
      offerWorkflowChoice: true,
      workspace: twoWorkflowWorkspace(),
    });
    try {
      expect(harness.getController().steps).toEqual(["type", "workflow", "details"]);
      expect(harness.getController().workflowSummary).toEqual({
        label: specPlanBuildWorkflow.definition.label,
        fromRepository: false,
      });
      expect(harness.getController().typeStepChoices.map(({ value }) => value)).toEqual([
        "feature",
        "bug",
        "task",
      ]);
      expect(harness.getController().workflowsForType).toEqual([]);
      // Both workflows take a bug, so the form opens the workflow step with the default picked.
      act(() => harness.getController().selectCreateIssueType("bug"));
      expect(harness.getController().step).toBe("workflow");
      expect(harness.getController().stepBefore).toBe("type");
      expect(harness.getController().workflowsForType.map(({ reference }) => reference.id)).toEqual(
        [specPlanBuildWorkflow.reference.id, "review"],
      );
      expect(harness.getController().taskWorkflow?.reference.id).toBe(
        specPlanBuildWorkflow.reference.id,
      );
      act(() => harness.getController().selectWorkflow("review"));
      expect(harness.getController().step).toBe("workflow");
      expect(harness.getController().stepAfter).toBe("details");
      act(() => harness.getController().setStep("details"));
      const controller = harness.getController();
      expect(controller.step).toBe("details");
      expect(controller.stepBefore).toBe("workflow");
      expect(controller.taskWorkflow?.reference.id).toBe("review");
      expect(controller.state.issueType).toBe("bug");
      act(() => harness.getController().updateState({ title: "Draft" }));
      await act(async () => {
        await harness.getController().submit();
      });
      expect(createTask).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceId: "workspace-1" }),
        expect.objectContaining({ title: "Draft", issueType: "bug", workflowId: "review" }),
        undefined,
        undefined,
      );
    } finally {
      harness.unmount();
    }
  });

  test("reopens a failed new task on its details step with its type and workflow", async () => {
    const harness = renderController({
      createTask: async () => {
        throw new Error("Save failed");
      },
      offerWorkflowChoice: true,
      workspace: twoWorkflowWorkspace(),
    });
    try {
      // Only the built-in workflow takes a task, so the form goes on to the details.
      act(() => harness.getController().selectCreateIssueType("task"));
      expect(harness.getController().step).toBe("details");
      act(() => harness.getController().updateState({ title: "Draft" }));
      await act(async () => {
        await harness.getController().submit();
      });
      act(() => harness.setOpen(true));

      const controller = harness.getController();
      expect(controller.step).toBe("details");
      expect(controller.selectedCreateIssueType).toBe("task");
      expect(controller.taskWorkflow?.reference.id).toBe(specPlanBuildWorkflow.reference.id);
      expect(controller.state.title).toBe("Draft");
      expect(controller.footerError).toBe("Save failed");
    } finally {
      harness.unmount();
    }
  });

  test("a type that one workflow takes picks that workflow and goes on to the details", () => {
    const harness = renderController({
      offerWorkflowChoice: true,
      workspace: twoWorkflowWorkspace(),
      initialWorkflowId: "review",
    });
    try {
      // Both workflows take a bug, so the steps before a pick name the workflow step.
      expect(harness.getController().steps).toEqual(["type", "workflow", "details"]);
      // The review workflow has no "task" type.
      act(() => harness.getController().selectCreateIssueType("task"));
      expect(harness.getController().step).toBe("details");
      // The stepper and Back skip the workflow step, since one workflow takes the type.
      expect(harness.getController().steps).toEqual(["type", "details"]);
      expect(harness.getController().stepBefore).toBe("type");
      expect(harness.getController().taskWorkflow?.reference.id).toBe(
        specPlanBuildWorkflow.reference.id,
      );
    } finally {
      harness.unmount();
    }
  });

  test("asks for another workflow when the picked one is no longer enabled, and creates nothing", async () => {
    const createTask = mock(async () => {});
    const harness = renderController({
      createTask,
      offerWorkflowChoice: true,
      workspace: twoWorkflowWorkspace(),
      initialWorkflowId: "retired",
    });
    try {
      const controller = harness.getController();
      expect(controller.workflowRead.selectionError).toContain('Workflow "retired"');
      expect(controller.footerError).toContain("Pick another workflow");
      // The form stays open, so the type and workflow steps still work.
      expect(controller.isFormDisabled).toBe(false);
      act(() => harness.getController().updateState({ title: "Draft" }));
      await act(async () => {
        await harness.getController().submit();
      });
      expect(createTask).not.toHaveBeenCalled();
      act(() => harness.getController().selectCreateIssueType("task"));
      expect(harness.getController().workflowRead.selectionError).toBeNull();
      expect(harness.getController().taskWorkflow?.reference.id).toBe(
        specPlanBuildWorkflow.reference.id,
      );
    } finally {
      harness.unmount();
    }
  });

  test("keeps the workflow that the opener names while it takes the picked type", () => {
    const harness = renderController({
      offerWorkflowChoice: true,
      workspace: twoWorkflowWorkspace(),
      initialWorkflowId: "review",
    });
    try {
      expect(harness.getController().taskWorkflow?.reference.id).toBe("review");
      act(() => harness.getController().selectCreateIssueType("bug"));
      expect(harness.getController().step).toBe("workflow");
      expect(harness.getController().taskWorkflow?.reference.id).toBe("review");
    } finally {
      harness.unmount();
    }
  });

  test("goes from the workflow step to the details when a workspace switch leaves one workflow", () => {
    const harness = renderController({
      offerWorkflowChoice: true,
      workspace: twoWorkflowWorkspace(),
    });
    try {
      act(() => harness.getController().selectCreateIssueType("bug"));
      expect(harness.getController().step).toBe("workflow");
      act(() => harness.getController().workspacePicker!.select(otherWorkspace.workspaceId));
      const controller = harness.getController();
      expect(controller.workspacePicker?.target?.workspaceId).toBe(otherWorkspace.workspaceId);
      expect(controller.step).toBe("details");
      expect(controller.steps).toEqual(["type", "details"]);
      expect(controller.stepBefore).toBe("type");
      expect(controller.selectedCreateIssueType).toBe("bug");
    } finally {
      harness.unmount();
    }
  });

  test("names the picked workflow and its repository origin in the details summary", () => {
    const harness = renderController({
      offerWorkflowChoice: true,
      workspace: twoWorkflowWorkspace(true),
    });
    try {
      expect(harness.getController().workflowSummary).toEqual({
        label: specPlanBuildWorkflow.definition.label,
        fromRepository: false,
      });
      act(() => harness.getController().selectCreateIssueType("bug"));
      act(() => harness.getController().selectWorkflow("review"));
      expect(harness.getController().workflowSummary).toEqual({
        label: createReviewTaskWorkflow().definition.label,
        fromRepository: true,
      });
    } finally {
      harness.unmount();
    }
  });

  test("shows no choice for one enabled workflow and still names it in the create input", async () => {
    const createTask = mock(async () => {});
    const harness = renderController({ createTask, offerWorkflowChoice: true });
    try {
      expect(harness.getController().steps).toEqual(["type", "details"]);
      expect(harness.getController().workflowSummary).toBeUndefined();
      act(() => harness.getController().updateState({ title: "Draft" }));
      await act(async () => {
        await harness.getController().submit();
      });
      expect(createTask).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceId: "workspace-1" }),
        expect.objectContaining({ workflowId: specPlanBuildWorkflow.reference.id }),
        undefined,
        undefined,
      );
    } finally {
      harness.unmount();
    }
  });

  test("leaves the workflow to the host when the form offers no choice", async () => {
    const createTask = mock(async (_workspace: TaskCreateWorkspace, _input: TaskCreateInput) => {});
    const harness = renderController({ createTask, workspace: twoWorkflowWorkspace() });
    try {
      expect(harness.getController().steps).toEqual(["type", "details"]);
      expect(harness.getController().workflowSummary).toBeUndefined();
      expect(harness.getController().taskWorkflow?.reference.id).toBe(
        specPlanBuildWorkflow.reference.id,
      );
      act(() => harness.getController().updateState({ title: "Draft" }));
      await act(async () => {
        await harness.getController().submit();
      });
      expect(createTask.mock.calls[0]?.[1]).not.toHaveProperty("workflowId");
    } finally {
      harness.unmount();
    }
  });
});

describe("useTaskCreateModalController", () => {
  test.each(["create", "edit"])(
    "closes at once for a held %s request and restores the draft after failure",
    async (mode) => {
      let rejectRequest: ((reason: Error) => void) | undefined;
      const pendingRequest = new Promise<void>((_resolve, reject) => {
        rejectRequest = reject;
      });
      const createTask = mock(async () => pendingRequest);
      const updateTask = mock(async () => pendingRequest);
      const task = mode === "edit" ? createTaskCardFixture({ id: "task-1" }) : null;
      const harness = renderController({ task, updateTask, createTask });
      try {
        act(() =>
          harness.getController().updateState({ title: "Draft", description: "Draft body" }),
        );
        let submission: Promise<void> | undefined;
        act(() => {
          submission = harness.getController().submit();
        });
        expect(harness.isOpen()).toBe(false);
        expect(mode === "create" ? createTask : updateTask).toHaveBeenCalledTimes(1);

        await act(async () => {
          rejectRequest?.(new Error("Save failed"));
          await submission;
        });
        act(() => harness.setOpen(true));
        expect(harness.getController().isFormDisabled).toBe(false);
        expect(harness.getController().state.description).toBe("Draft body");
        expect(harness.getController().footerError).toBe("Save failed");
      } finally {
        harness.unmount();
      }
    },
  );

  test("keeps a newer form of the same draft when a held save fails", async () => {
    let rejectRequest: ((reason: Error) => void) | undefined;
    const createTask = mock(
      async () =>
        new Promise<void>((_resolve, reject) => {
          rejectRequest = reject;
        }),
    );
    const harness = renderController({ createTask });
    try {
      act(() => harness.getController().updateState({ title: "First" }));
      let submission: Promise<void> | undefined;
      act(() => {
        submission = harness.getController().submit();
      });
      act(() => harness.setOpen(true));
      expect(harness.getController().state.title).toBe("");
      act(() => harness.getController().updateState({ title: "Second" }));

      await act(async () => {
        rejectRequest?.(new Error("Save failed"));
        await submission;
      });
      expect(harness.getController().state.title).toBe("Second");
      expect(harness.getController().footerError).toBeNull();
      act(() => harness.setOpen(false));
      act(() => harness.setOpen(true));
      expect(harness.getController().state.title).toBe("Second");
      expect(harness.getController().footerError).toBeNull();
    } finally {
      harness.unmount();
    }
  });

  test("creates one task for a double tap that comes before the busy state renders", async () => {
    const createTask = mock(async () => {});
    const harness = renderController({ createTask });
    try {
      act(() => harness.getController().updateState({ title: "Draft" }));

      await act(async () => {
        const controller = harness.getController();
        await Promise.all([controller.submit(), controller.submit()]);
      });

      expect(createTask).toHaveBeenCalledTimes(1);
    } finally {
      harness.unmount();
    }
  });

  test("saves once when the closing form takes a second press", async () => {
    const createTask = mock(async () => {});
    const harness = renderController({ createTask });
    try {
      act(() => harness.getController().updateState({ title: "Draft" }));
      await act(async () => {
        await harness.getController().submit();
      });
      await act(async () => {
        await harness.getController().submit();
        await harness.getController().close();
      });

      expect(createTask).toHaveBeenCalledTimes(1);
    } finally {
      harness.unmount();
    }
  });

  test.each(["create", "edit"])(
    "offers Reopen on the failure message of a %s save with a draft to come back to",
    async (mode) => {
      const reopen = mock(() => {});
      const fail = async (): Promise<void> => {
        throw new Error("Save failed");
      };
      const createTask = mock<TasksStateContextValue["createTask"]>(fail);
      const updateTask = mock<TasksStateContextValue["updateTask"]>(fail);
      const task = mode === "edit" ? createTaskCardFixture({ id: "task-1" }) : null;
      const harness = renderController({
        task,
        createTask,
        updateTask,
        onReopen: reopen,
      });
      try {
        act(() => harness.getController().updateState({ title: "Draft" }));
        await act(async () => {
          await harness.getController().submit();
        });
        const action =
          mode === "create" ? createTask.mock.calls[0]?.[3] : updateTask.mock.calls[0]?.[3];
        expect(action?.label).toBe("Reopen");
        action?.onClick();
        expect(reopen).toHaveBeenCalledTimes(1);
      } finally {
        harness.unmount();
      }
    },
  );

  test("keeps a failed save for the next opening when a newer empty form of its draft closes", async () => {
    const save = Promise.withResolvers<void>();
    const createTask = mock(async () => save.promise);
    const harness = renderController({ createTask });
    try {
      act(() => harness.getController().updateState({ title: "First" }));
      let submission: Promise<void> | undefined;
      act(() => {
        submission = harness.getController().submit();
      });
      act(() => harness.setOpen(true));
      await act(async () => {
        save.reject(new Error("Save failed"));
        await submission;
      });
      expect(harness.getController().state.title).toBe("");
      await act(async () => {
        await harness.getController().close();
      });
      act(() => harness.setOpen(true));

      expect(harness.getController().state.title).toBe("First");
      expect(harness.getController().footerError).toBe("Save failed");
    } finally {
      harness.unmount();
    }
  });

  test("keeps the prefilled title of a failed new task in a normal opening of New task", async () => {
    const connection = createTestClientConnection();
    const first = renderController({
      connection,
      initialTitle: "Write release notes",
      createTask: async () => {
        throw new Error("Save failed");
      },
    });
    act(() => first.getController().selectCreateIssueType("task"));
    await act(async () => {
      await first.getController().submit();
    });
    first.unmount();

    const second = renderController({ connection });
    try {
      expect(second.getController().state.title).toBe("Write release notes");
      expect(second.getController().footerError).toBe("Save failed");
    } finally {
      second.unmount();
    }
  });

  test("keeps the failure of a reopened draft after its editor unmounts without a close", async () => {
    const connection = createTestClientConnection();
    const task = createTaskCardFixture({ id: "task-1", title: "Saved" });
    const first = renderController({
      task,
      connection,
      updateTask: async () => {
        throw new Error("Save failed");
      },
    });
    act(() => first.getController().updateState({ title: "Local" }));
    await act(async () => {
      await first.getController().submit();
    });
    act(() => first.setOpen(true));
    act(() => first.getController().updateState({ title: "Local edit" }));
    first.unmount();

    const second = renderController({ task, connection });
    try {
      expect(second.getController().state.title).toBe("Local edit");
      expect(second.getController().footerError).toBe("Save failed");
    } finally {
      second.unmount();
    }
  });

  test("starts a new task with the requested title", () => {
    const harness = renderController({ initialTitle: "Write docs" });
    try {
      expect(harness.getController().state.title).toBe("Write docs");
      expect(harness.getController().step).toBe("type");
    } finally {
      harness.unmount();
    }
  });

  test("counts a type or label choice of a new task as an edit", () => {
    const harness = renderController({ initialTitle: "Write docs" });
    try {
      expect(harness.getController().isTaskDraftDirty).toBe(false);

      act(() => harness.getController().selectCreateIssueType("bug"));
      expect(harness.getController().isTaskDraftDirty).toBe(true);
    } finally {
      harness.unmount();
    }

    const labels = renderController();
    try {
      act(() => labels.getController().updateState({ labels: ["mobile"] }));
      expect(labels.getController().isTaskDraftDirty).toBe(true);
    } finally {
      labels.unmount();
    }
  });

  test("counts an edit only while the draft differs from the saved task", () => {
    const task = createTaskCardFixture({ id: "task-1", priority: 2, labels: ["api"] });
    const harness = renderController({ task });
    try {
      expect(harness.getController().isTaskDraftDirty).toBe(false);

      act(() => harness.getController().updateState({ priority: 1 }));
      expect(harness.getController().isTaskDraftDirty).toBe(true);

      act(() => harness.getController().updateState({ priority: 2 }));
      expect(harness.getController().isTaskDraftDirty).toBe(false);
    } finally {
      harness.unmount();
    }
  });

  test("rehydrates an untouched draft when the open task changes with the same ID", async () => {
    const original = createTaskCardFixture({
      id: "task-1",
      title: "Original",
      description: "Original description",
    });
    const replacement = createTaskCardFixture(original, {
      title: "Updated",
      description: "Updated description",
      updatedAt: "2026-07-25T11:00:00.000Z",
    });
    const harness = renderController({ task: original });

    await act(async () => {
      harness.replaceTask(replacement);
    });

    expect(harness.getController().state.title).toBe("Updated");
    expect(harness.getController().state.description).toBe("Updated description");
    expect(harness.getController().footerError).toBeNull();
    harness.unmount();
  });

  test("keeps edited fields and submits only those fields after a saved task change", async () => {
    const updateCalls: Array<{ taskId: string; patch: unknown }> = [];
    const original = createTaskCardFixture({
      id: "task-1",
      title: "Original",
      description: "Original description",
    });
    const replacement = createTaskCardFixture(original, {
      description: "Changed elsewhere",
      title: "New saved title",
      updatedAt: "2026-07-25T11:00:00.000Z",
    });
    const harness = renderController({
      task: original,
      updateTask: async (taskId, patch) => {
        updateCalls.push({ taskId, patch });
      },
    });

    act(() => {
      harness.getController().updateState({ description: "Local draft" });
    });
    await act(async () => {
      harness.replaceTask(replacement);
    });

    expect(harness.getController().state.description).toBe("Local draft");
    expect(harness.getController().state.title).toBe("New saved title");
    expect(harness.getController().footerError).toBeNull();
    await act(async () => {
      await harness.getController().submit();
    });
    expect(updateCalls).toEqual([{ taskId: "task-1", patch: { description: "Local draft" } }]);
    harness.unmount();
  });

  test("restores a task draft after its editor unmounts without mixing hosts", () => {
    const task = createTaskCardFixture({ id: "task-1", title: "Saved" });
    const first = renderController({ task });
    act(() => first.getController().updateState({ title: "Unsaved" }));
    first.unmount();
    const restored = renderController({ task, connection: first.connection });
    const otherHost = renderController({ task });
    try {
      expect(restored.getController().state.title).toBe("Unsaved");
      expect(otherHost.getController().state.title).toBe("Saved");
    } finally {
      restored.unmount();
      otherHost.unmount();
    }
  });

  test("marks a lost save result and keeps the edits", async () => {
    const updateTask = mock(async () => {
      throw new RemoteConnectionError({
        code: "outcome_unknown",
        message: "The result of task_update was lost.",
        nextAction: "Read current host state to check the outcome.",
      });
    });
    const harness = renderController({ task: createTaskCardFixture({ id: "task-1" }), updateTask });
    try {
      act(() => harness.getController().updateState({ title: "Local title" }));
      await act(async () => {
        await harness.getController().submit();
      });
      act(() => harness.setOpen(true));
      expect(harness.getController().state.title).toBe("Local title");
      expect(harness.getController().footerErrorOutcomeUnknown).toBe(true);
      expect(harness.getController().footerError).toBe(
        "The result of task_update was lost. Read current host state to check the outcome.",
      );
    } finally {
      harness.unmount();
    }
  });

  test.each(["open", "reopened"] as const)(
    "blocks a document save when the host changes a draft in the %s editor",
    async (editor) => {
      const saveDocument = mock(async () => ({ updatedAt: "2026-07-25T12:00:00.000Z" }));
      let document = { markdown: "# Spec", updatedAt: "2026-07-25T10:00:00.000Z" };
      const documentState = createDocumentState({
        saveDocument,
        loadDocument: async () => document,
      });
      let task = createTaskCardFixture({
        id: "task-1",
        artifactSummary: specSavedAt(document.updatedAt),
      });
      let harness = renderController({ task, documentState });
      try {
        act(() => harness.getController().requestSectionChange({ artifactCode: "spec" }));
        await act(async () => {
          await Promise.resolve();
        });
        act(() => harness.getController().updateDocumentDraft("spec", "# Local spec"));
        document = { markdown: "# New host spec", updatedAt: "2026-07-25T11:00:00.000Z" };
        task = createTaskCardFixture(task, { artifactSummary: specSavedAt(document.updatedAt) });
        if (editor === "reopened") {
          harness.unmount();
          harness = renderController({ task, documentState, connection: harness.connection });
          act(() => harness.getController().requestSectionChange({ artifactCode: "spec" }));
        } else {
          harness.replaceTask(task);
        }
        await act(async () => {
          await Promise.resolve();
        });
        await act(async () => {
          await harness.getController().saveActiveDocument();
        });

        expect(saveDocument).not.toHaveBeenCalled();
        expect(harness.getController().activeDraft).toBe("# Local spec");
        expect(harness.getController().footerError).toBe(
          "This document changed on the host while you were editing. Your edits are kept. Copy what you need, then close and reopen the task to load the latest version.",
        );
        expect(harness.getController().isSavingDocument).toBeNull();
      } finally {
        harness.unmount();
      }
    },
  );

  test("saves a document again while the task card still shows the version before its save", async () => {
    const saveDocument = mock(async () => ({ updatedAt: "2026-07-25T12:00:00.000Z" }));
    const harness = renderController({
      task: createTaskCardFixture({
        id: "task-1",
        artifactSummary: specSavedAt("2026-07-25T10:00:00.000Z"),
      }),
      documentState: createDocumentState({ saveDocument }),
    });
    try {
      act(() => harness.getController().requestSectionChange({ artifactCode: "spec" }));
      await act(async () => {
        await Promise.resolve();
      });
      for (const draft of ["# First", "# Second"]) {
        act(() => harness.getController().updateDocumentDraft("spec", draft));
        await act(async () => {
          await harness.getController().saveActiveDocument();
        });
      }

      expect(saveDocument).toHaveBeenCalledTimes(2);
      expect(harness.getController().footerError).toBeNull();
    } finally {
      harness.unmount();
    }
  });

  test.each(["save", "discard", "connection disposal"] as const)(
    "retains a staged description image through unmount until %s",
    async (finish) => {
      const assetId = "550e8400-e29b-41d4-a716-446655440000";
      const bytes = new Set<string>();
      const releasePreview = mock((_url: string) => {});
      const taskAssetStage = mock(async () => {
        bytes.add(assetId);
        return {
          assetId,
          scope: "description" as const,
          originalName: "diagram.png",
          verifiedMediaType: "image/png" as const,
          byteSize: 3,
        };
      });
      const taskAssetDiscardStaged = mock(
        async ({ assetIds }: Parameters<HostClient["taskAssetDiscardStaged"]>[0]) => {
          for (const id of assetIds) bytes.delete(id);
        },
      );
      const connection = createTestClientConnection({
        client: { taskAssetStage, taskAssetDiscardStaged },
      });
      const task = createTaskCardFixture({ id: "task-1" });
      const readAssetIds = (markdown: string) =>
        new Set(markdown.includes(assetId) ? [assetId] : []);
      const updateTask = mock(
        async (
          _taskId: string,
          _patch: Parameters<TasksStateContextValue["updateTask"]>[1],
          assets?: Parameters<TasksStateContextValue["updateTask"]>[2],
        ) => {
          if (!bytes.has(assetId) || !assets?.stagedAssetIds.includes(assetId))
            throw new Error("The staged image is missing.");
        },
      );
      const original = renderController({
        task,
        connection,
        collectAssetIds: readAssetIds,
        revokePreviewUrl: releasePreview,
      });
      await act(async () => {
        await original
          .getController()
          .stageDescriptionImage({ name: "diagram.png", type: "image/png", size: 3 });
      });
      act(() =>
        original.getController().updateState({ description: `![Diagram](odt-asset://${assetId})` }),
      );
      original.unmount();
      expect(bytes.has(assetId)).toBe(true);
      expect(taskAssetDiscardStaged).not.toHaveBeenCalled();
      expect(releasePreview).not.toHaveBeenCalled();
      const restored = renderController({
        task,
        connection,
        updateTask,
        collectAssetIds: readAssetIds,
        revokePreviewUrl: releasePreview,
      });
      let restoredMounted = true;
      try {
        expect(restored.getController().state.description).toContain(assetId);
        expect(restored.getController().descriptionAssetPreviews.get(assetId)).toBe(
          "preview:diagram.png",
        );
        await act(async () => {
          if (finish === "save") await restored.getController().submit();
          else if (finish === "discard") await restored.getController().close();
          else {
            restored.unmount();
            restoredMounted = false;
            await connection.dispose();
          }
        });
        if (finish === "save") {
          expect(updateTask).toHaveBeenCalledWith(
            task.id,
            expect.objectContaining({ description: expect.stringContaining(assetId) }),
            { stagedAssetIds: [assetId] },
            undefined,
          );
          expect(restored.getController().footerError).toBeNull();
          expect(bytes.has(assetId)).toBe(true);
        } else {
          expect(bytes.has(assetId)).toBe(false);
          expect(updateTask).not.toHaveBeenCalled();
        }
      } finally {
        if (restoredMounted) restored.unmount();
      }
      expect(taskAssetDiscardStaged).toHaveBeenCalledTimes(finish === "save" ? 0 : 1);
      expect(releasePreview).toHaveBeenCalledWith("preview:diagram.png");
      expect(releasePreview).toHaveBeenCalledTimes(1);
    },
  );

  test("keeps the staged images of a held save through the close and gives them back after a failure", async () => {
    const assetId = stagedAssetId;
    const { taskAssetStage, taskAssetDiscardStaged } = stagedImageHost();
    const releasePreview = mock((_url: string) => {});
    const saves: Array<PromiseWithResolvers<void>> = [];
    const updateTask = mock(async () => {
      const save = Promise.withResolvers<void>();
      saves.push(save);
      await save.promise;
    });
    const harness = renderController({
      task: createTaskCardFixture({ id: "task-1" }),
      updateTask,
      client: { taskAssetStage, taskAssetDiscardStaged },
      collectAssetIds: readStagedAssetIds,
      revokePreviewUrl: releasePreview,
    });
    try {
      await stageReferencedImage(harness);
      let submission: Promise<void> | undefined;
      act(() => {
        submission = harness.getController().submit();
      });
      expect(harness.isOpen()).toBe(false);
      expect(updateTask).toHaveBeenLastCalledWith(
        "task-1",
        expect.objectContaining({ description: expect.stringContaining(assetId) }),
        { stagedAssetIds: [assetId] },
        undefined,
      );
      expect(taskAssetDiscardStaged).not.toHaveBeenCalled();
      expect(releasePreview).not.toHaveBeenCalled();

      await act(async () => {
        saves[0]!.reject(new Error("Save failed"));
        await submission;
      });
      expect(taskAssetDiscardStaged).not.toHaveBeenCalled();
      act(() => harness.setOpen(true));
      expect(harness.getController().footerError).toBe("Save failed");
      expect(harness.getController().descriptionAssetPreviews.get(assetId)).toBe(
        "preview:diagram.png",
      );

      act(() => {
        submission = harness.getController().submit();
      });
      expect(updateTask).toHaveBeenLastCalledWith(
        "task-1",
        expect.objectContaining({ description: expect.stringContaining(assetId) }),
        { stagedAssetIds: [assetId] },
        undefined,
      );
      await act(async () => {
        saves[1]!.resolve();
        await submission;
      });
      expect(taskAssetDiscardStaged).not.toHaveBeenCalled();
      expect(releasePreview).toHaveBeenCalledTimes(1);
    } finally {
      harness.unmount();
    }
  });

  test("gives a failed save its staged images back after its editor unmounts", async () => {
    const assetId = stagedAssetId;
    const { taskAssetStage, taskAssetDiscardStaged } = stagedImageHost();
    const connection = createTestClientConnection({
      client: { taskAssetStage, taskAssetDiscardStaged },
    });
    const task = createTaskCardFixture({ id: "task-1" });
    const collectAssetIds = readStagedAssetIds;
    const sheet = renderController({
      task,
      connection,
      collectAssetIds,
      updateTask: async () => {
        throw new Error("Save failed");
      },
    });
    await stageReferencedImage(sheet);
    await act(async () => {
      await sheet.getController().submit();
    });
    sheet.unmount();

    const reopened = renderController({ task, connection, collectAssetIds });
    try {
      expect(taskAssetDiscardStaged).not.toHaveBeenCalled();
      expect(reopened.getController().footerError).toBe("Save failed");
      expect(reopened.getController().state.description).toContain(assetId);
      expect(reopened.getController().descriptionAssetPreviews.get(assetId)).toBe(
        "preview:diagram.png",
      );
    } finally {
      reopened.unmount();
    }
  });

  test("shows a failed image discard on a document section and clears the discard request", async () => {
    const taskAssetStage = mock(async () => ({
      assetId: "550e8400-e29b-41d4-a716-446655440000",
      scope: "description" as const,
      originalName: "diagram.png",
      verifiedMediaType: "image/png" as const,
      byteSize: 3,
    }));
    const taskAssetDiscardStaged = mock(async () => {
      throw new Error("The host is offline.");
    });
    const harness = renderController({
      task: createTaskCardFixture({ id: "task-1" }),
      client: { taskAssetStage, taskAssetDiscardStaged },
    });
    try {
      await act(async () => {
        await harness
          .getController()
          .stageDescriptionImage({ name: "diagram.png", type: "image/png", size: 3 });
      });
      act(() => harness.getController().requestSectionChange({ artifactCode: "spec" }));
      await act(async () => {
        await Promise.resolve();
      });
      act(() => harness.getController().updateDocumentDraft("spec", "# Local spec"));
      await act(async () => {
        await harness.getController().close();
      });
      expect(harness.getController().pendingDiscardIntent).toEqual({ type: "close-modal" });

      await act(async () => {
        await harness.getController().confirmDiscard();
      });

      expect(taskAssetDiscardStaged).toHaveBeenCalledTimes(1);
      expect(harness.getController().pendingDiscardIntent).toBeNull();
      expect(harness.feedback.shownOf("error")).toEqual([
        {
          kind: "error",
          message: "Could not discard images",
          options: { description: "The host is offline." },
        },
      ]);
    } finally {
      harness.unmount();
    }
  });

  test("lets an open task change its issue type and submits only the changed type", async () => {
    const updateCalls: Array<{ taskId: string; patch: unknown }> = [];
    const task = createTaskCardFixture({ id: "task-1", status: "open", issueType: "task" });
    const harness = renderController({
      task,
      updateTask: async (taskId, patch) => {
        updateCalls.push({ taskId, patch });
      },
    });
    try {
      expect(harness.getController().issueTypeAction?.kind).toBe("pick");
      act(() => {
        const action = harness.getController().issueTypeAction;
        if (action?.kind === "pick") action.select("feature");
      });
      expect(harness.getController().state.issueType).toBe("feature");
      expect(harness.getController().isTaskDraftDirty).toBe(true);
      await act(async () => {
        await harness.getController().submit();
      });
      expect(updateCalls).toEqual([{ taskId: "task-1", patch: { issueType: "feature" } }]);
    } finally {
      harness.unmount();
    }
  });

  test("blocks issue type edits when the task status is in_progress", async () => {
    const updateCalls: Array<{ taskId: string; patch: unknown }> = [];
    const task = createTaskCardFixture({ id: "task-1", status: "in_progress", issueType: "task" });
    const harness = renderController({
      task,
      updateTask: async (taskId, patch) => {
        updateCalls.push({ taskId, patch });
      },
    });
    try {
      expect(harness.getController().issueTypeAction).toBeNull();
      act(() => harness.getController().updateState({ title: "Updated", issueType: "bug" }));
      expect(harness.getController().state.issueType).toBe("task");
      expect(harness.feedback.shownOf("info")).toEqual([]);
      await act(async () => {
        await harness.getController().submit();
      });
      expect(updateCalls).toEqual([{ taskId: "task-1", patch: { title: "Updated" } }]);
    } finally {
      harness.unmount();
    }
  });

  test.each(["open", "reopened"] as const)(
    "resets an unsaved issue type draft when a task leaves open in the %s editor",
    async (editor) => {
      const original = createTaskCardFixture({
        id: "task-1",
        status: "open",
        issueType: "task",
        title: "Original",
      });
      const started = createTaskCardFixture(original, {
        status: "in_progress",
        updatedAt: "2026-07-25T11:00:00.000Z",
      });
      let harness = renderController({ task: original });
      const { feedback } = harness;
      try {
        act(() => harness.getController().updateState({ title: "Edited", issueType: "feature" }));
        expect(harness.getController().state.issueType).toBe("feature");
        if (editor === "reopened") {
          harness.unmount();
          harness = renderController({ task: started, connection: harness.connection });
        } else {
          await act(async () => {
            harness.replaceTask(started);
          });
        }
        expect(harness.getController().issueTypeAction).toBeNull();
        expect(harness.getController().state.issueType).toBe("task");
        expect(harness.getController().state.title).toBe("Edited");
        expect(feedback.shownOf("info")).toEqual([
          {
            kind: "info",
            message: "Issue type not changed",
            options: {
              id: "task-issue-type-reverted:task-1",
              description: "Only open tasks can change their issue type.",
            },
          },
        ]);
      } finally {
        harness.unmount();
      }
    },
  );

  test("drops a pending issue type change when the live task leaves the board while retained", async () => {
    const updateCalls: Array<{ taskId: string; patch: unknown }> = [];
    const original = createTaskCardFixture({
      id: "task-1",
      status: "open",
      issueType: "task",
      title: "Original",
    });
    const harness = renderController({
      task: original,
      updateTask: async (taskId, patch) => {
        updateCalls.push({ taskId, patch });
      },
    });
    try {
      act(() => harness.getController().updateState({ title: "Edited", issueType: "feature" }));
      expect(harness.getController().issueTypeAction?.kind).toBe("pick");
      expect(harness.getController().state.issueType).toBe("feature");

      await act(async () => {
        harness.setTasks([]);
      });

      expect(harness.getController().issueTypeAction).toBeNull();
      expect(harness.getController().state.issueType).toBe("task");
      expect(harness.getController().state.title).toBe("Edited");
      expect(harness.feedback.shownOf("info")).toEqual([
        {
          kind: "info",
          message: "Issue type not changed",
          options: {
            id: "task-issue-type-reverted:task-1",
            description: "Only open tasks can change their issue type.",
          },
        },
      ]);

      await act(async () => {
        await harness.getController().submit();
      });
      expect(updateCalls).toEqual([{ taskId: "task-1", patch: { title: "Edited" } }]);
    } finally {
      harness.unmount();
    }
  });

  test("disables issue type changes when the task workflow declares only one issue type", () => {
    const singleTypeWorkflow = createTaskWorkflow(
      { ...reviewTaskDefinition(), issueTypes: [{ id: "bug", label: "Fix" }] },
      reviewTaskPromptTemplates,
      reviewTaskRoles,
    );
    const task = createTaskCardFixture({
      id: "task-1",
      status: "open",
      issueType: "bug",
      workflow: singleTypeWorkflow.reference,
      taskWorkflow: singleTypeWorkflow,
    });
    const harness = renderController({ task });
    try {
      expect(harness.getController().issueTypeAction).toBeNull();
    } finally {
      harness.unmount();
    }
  });

  test("keeps a pending issue type edit while viewing another workspace and submits it after returning", async () => {
    const updateCalls: Array<{ taskId: string; patch: unknown }> = [];
    const task = createTaskCardFixture({
      id: "task-1",
      status: "open",
      issueType: "task",
      title: "Original",
    });
    const harness = renderController({
      task,
      destination: activeWorkspace,
      updateTask: async (taskId, patch) => {
        updateCalls.push({ taskId, patch });
      },
    });
    try {
      act(() => harness.getController().updateState({ title: "Edited", issueType: "feature" }));
      expect(harness.getController().state.issueType).toBe("feature");

      await act(async () => {
        harness.setActiveWorkspace(otherWorkspace);
        harness.setTasks([]);
      });
      expect(harness.getController().destinationError).not.toBeNull();
      expect(harness.getController().issueTypeAction).toBeNull();
      expect(harness.getController().state.issueType).toBe("feature");
      expect(harness.feedback.shownOf("info")).toEqual([]);

      await act(async () => {
        harness.setActiveWorkspace(activeWorkspace);
        harness.setTasksAreCurrent(false);
        harness.setTasks([]);
      });
      expect(harness.getController().destinationError).toBeNull();
      expect(harness.getController().issueTypeAction).toBeNull();
      expect(harness.getController().state.issueType).toBe("feature");
      expect(harness.feedback.shownOf("info")).toEqual([]);

      await act(async () => {
        await harness.getController().submit();
      });
      expect(updateCalls).toEqual([]);
      expect(harness.getController().footerError).toBe(
        "Wait for tasks to finish loading before saving an issue type change.",
      );
      expect(harness.getController().state.issueType).toBe("feature");

      await act(async () => {
        harness.setTasksAreCurrent(true);
        harness.setTasks([task]);
      });
      expect(harness.getController().destinationError).toBeNull();
      expect(harness.getController().issueTypeAction?.kind).toBe("pick");
      expect(harness.getController().state.issueType).toBe("feature");

      await act(async () => {
        await harness.getController().submit();
      });
      expect(updateCalls).toEqual([
        { taskId: "task-1", patch: { title: "Edited", issueType: "feature" } },
      ]);
    } finally {
      harness.unmount();
    }
  });

  test("keeps a recovery lock active when a pending issue type edit is reverted", async () => {
    const task = createTaskCardFixture({
      id: "task-1",
      status: "open",
      issueType: "task",
      title: "Original",
    });
    const harness = renderController({
      task,
      updateTask: async () => {
        throw new HostInvokeError("Could not commit description images.", {
          kind: "task_asset",
          taskAssetFailure: {
            operation: "update",
            code: "partial_state",
            taskId: "task-1",
            assetIds: ["550e8400-e29b-41d4-a716-446655440000"],
            failedPhase: "commit_assets",
            durableState: "committed_cleanup_pending",
            retryAllowed: false,
            message: "Could not commit description images.",
          },
        });
      },
    });
    try {
      act(() => harness.getController().updateState({ issueType: "feature" }));
      await act(async () => {
        await harness.getController().submit();
      });
      act(() => harness.setOpen(true));
      expect(harness.getController().isRecoveryBlocked).toBe(true);
      expect(harness.getController().footerError).toContain("Could not commit description images.");

      await act(async () => {
        harness.replaceTask(
          createTaskCardFixture(task, {
            status: "in_progress",
            title: "Changed on host",
            updatedAt: "2026-07-25T11:00:00.000Z",
          }),
        );
      });
      expect(harness.getController().state.issueType).toBe("task");
      expect(harness.getController().state.title).toBe("Changed on host");
      expect(harness.getController().isRecoveryBlocked).toBe(true);
      expect(harness.getController().footerError).toContain("Could not commit description images.");
    } finally {
      harness.unmount();
    }
  });
});
