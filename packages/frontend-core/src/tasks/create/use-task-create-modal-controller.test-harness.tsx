import { testWorkspaceRecordCheckouts } from "../../test-support/runner-fixture";
/** The shared render harness of the New task and Edit task controller tests. */
import {
  createTasksStateFixture,
  createWorkspaceRecordFixture,
} from "../../test-support/shared-test-fixtures";
import type { ClientConnection } from "../../connection/client-connection";
import { workflowQueryKeys, type WorkspaceWorkflows } from "../../queries/workflows";
import { builtinWorkspaceWorkflowsFixture } from "../../test-support/workflow-fixtures";
import { type ResolvedTaskCard as TaskCard } from "@openducktor/workflows";
import "../../test-support/dom-environment";
import { mock } from "bun:test";
import type { HostClient } from "@openducktor/host-client";
import { render } from "@testing-library/react";
import type { WorkspaceRecord } from "@openducktor/contracts";
import type { ReactElement, ReactNode } from "react";
import {
  ActiveWorkspaceContext,
  DocumentStateContext,
  TasksStateContext,
  WorkspaceScopeContext,
} from "../../app-state/app-state-contexts";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { createFeedbackFake } from "../../test-support/feedback-fake";
import { createTestClientConnection } from "../../test-support/test-client-connection";
import type { ActiveWorkspace } from "../../types/session-slices";
import type { DocumentStateContextValue, TasksStateContextValue } from "../../types/state-slices";
import { useTaskCreateModalController } from "./use-task-create-modal-controller";
import type { TaskCreateDestination } from "./use-task-create-workspace";

type TestImage = { name: string; type: string; size: number };

export const activeWorkspace: ActiveWorkspace = {
  workspaceId: "workspace-1",
  workspaceName: "Workspace",
  checkouts: testWorkspaceRecordCheckouts("/repo"),
};

export const otherWorkspace: ActiveWorkspace = {
  workspaceId: "workspace-2",
  workspaceName: "Other workspace",
  checkouts: testWorkspaceRecordCheckouts("/other-repo"),
};
export const openWorkspaces: WorkspaceRecord[] = [activeWorkspace, otherWorkspace].map(
  (workspace) => createWorkspaceRecordFixture(workspace),
);

export const createDocumentState = (
  overrides: Partial<DocumentStateContextValue> = {},
): DocumentStateContextValue => ({
  loadDocument: async (_taskId, code) =>
    code === "spec"
      ? { markdown: "# Spec", updatedAt: "2026-07-25T10:00:00.000Z" }
      : { markdown: "", updatedAt: null },
  saveDocument: async () => ({ updatedAt: "2026-07-25T10:00:00.000Z" }),
  ...overrides,
});

const readFileBase64 = async (_file: TestImage): Promise<string> => "AQID";
const createPreviewUrl = (file: TestImage): string => `preview:${file.name}`;
const revokePreviewUrl = (_url: string): void => {};
const collectAssetIds = (_markdown: string): Set<string> => new Set();
// The platform removes images with its Markdown parser. The tests drop each line with an asset.
const removeAssetImages = (markdown: string, assetIds: ReadonlySet<string>): string =>
  markdown
    .split("\n")
    .filter((line) => !Array.from(assetIds).some((assetId) => line.includes(assetId)))
    .join("\n");

export const specSavedAt = (updatedAt: string): TaskCard["artifactSummary"] => ({
  spec: { present: true, updatedAt },
  plan: { present: false },
  qaReport: { present: false },
});

export const stagedAssetId = "550e8400-e29b-41d4-a716-446655440000";
/** A host client that stages one image. */
export const stagedImageHost = () => ({
  taskAssetStage: mock(async () => ({
    assetId: stagedAssetId,
    scope: "description" as const,
    originalName: "diagram.png",
    verifiedMediaType: "image/png" as const,
    byteSize: 3,
  })),
  taskAssetDiscardStaged: mock(async () => {}),
});
/** Reads the staged asset ID from a description. */
export const readStagedAssetIds = (markdown: string) =>
  new Set(markdown.includes(stagedAssetId) ? [stagedAssetId] : []);

type Controller = ReturnType<typeof useTaskCreateModalController<TestImage>>;

type RenderOptions = {
  task?: TaskCard | null;
  updateTask?: TasksStateContextValue["updateTask"];
  createTask?: TasksStateContextValue["createTask"];
  /** New task starts in the active workspace unless a test names another destination. */
  destination?: TaskCreateDestination | null;
  workspaces?: WorkspaceRecord[];
  initialTitle?: string;
  documentState?: DocumentStateContextValue;
  client?: Partial<HostClient>;
  connection?: ClientConnection;
  collectAssetIds?: (markdown: string) => Set<string>;
  revokePreviewUrl?: (url: string) => void;
  offerWorkflowChoice?: boolean;
  /** The workflows of the active workspace. */
  workspace?: WorkspaceWorkflows;
  initialWorkflowId?: string | null;
  onReopen?: () => void;
};

export const renderController = ({
  task = null,
  updateTask = async () => {},
  createTask = async () => {},
  destination: requestedDestination,
  workspaces: initialWorkspaces = openWorkspaces,
  initialTitle = "",
  documentState = createDocumentState(),
  client = {},
  connection: providedConnection,
  collectAssetIds: readAssetIds = collectAssetIds,
  revokePreviewUrl: releasePreview = revokePreviewUrl,
  offerWorkflowChoice = false,
  workspace = builtinWorkspaceWorkflowsFixture,
  initialWorkflowId = null,
  onReopen,
}: RenderOptions = {}) => {
  let latest: Controller | null = null;
  const scopeOf = (workspaces: WorkspaceRecord[]) => ({
    workspaces,
    activeWorkspace: workspaces[0] ?? null,
  });
  let workspaceScope = scopeOf(initialWorkspaces);
  const activeWorkspaceOf = (next: ActiveWorkspace | null) => ({
    activeWorkspace: next,
    setActiveWorkspace: () => {},
  });
  let activeWorkspaceState = activeWorkspaceOf(activeWorkspace);
  const tasksStateOf = (tasksAreCurrent: boolean) =>
    createTasksStateFixture({ createTask, updateTask, tasksAreCurrent });
  let tasksState = tasksStateOf(true);
  let current = task;
  let currentTasks: TaskCard[] | null = null;
  let isOpen = true;
  const destination =
    requestedDestination === undefined ? (task ? null : activeWorkspace) : requestedDestination;
  const feedback = createFeedbackFake();
  const connection =
    providedConnection ??
    createTestClientConnection({
      feedback,
      client: {
        // The form reads the workflows again when it opens, so the host returns the seeded ones.
        workspaceWorkflowGet: async ({ workspaceId }) =>
          structuredClone(
            workspaceId === activeWorkspace.workspaceId
              ? workspace.context
              : builtinWorkspaceWorkflowsFixture.context,
          ),
        ...client,
      },
    });
  connection.queryClient.setQueryData(workflowQueryKeys.catalog, workspace.catalog);
  connection.queryClient.setQueryData(workflowQueryKeys.workspace(activeWorkspace), workspace);
  connection.queryClient.setQueryData(
    workflowQueryKeys.workspace(otherWorkspace),
    builtinWorkspaceWorkflowsFixture,
  );

  const Probe = ({
    current,
    liveTasks,
  }: {
    current: TaskCard | null;
    liveTasks: TaskCard[];
  }): null => {
    latest = useTaskCreateModalController({
      open: isOpen,
      // A save closes the form, as the desktop composer and the mobile sheet do.
      onOpenChange: (next) => {
        if (!next) {
          isOpen = false;
          rerender();
        }
      },
      tasks: liveTasks,
      task: current,
      destination,
      initialTitle,
      readFileBase64,
      createPreviewUrl,
      revokePreviewUrl: releasePreview,
      collectAssetIds: readAssetIds,
      removeAssetImages,
      offerWorkflowChoice,
      initialWorkflowId,
      onReopen,
    });
    return null;
  };

  const providers = (children: ReactNode): ReactElement => (
    <ClientConnectionProvider connection={connection}>
      <WorkspaceScopeContext.Provider value={workspaceScope}>
        <ActiveWorkspaceContext.Provider value={activeWorkspaceState}>
          <TasksStateContext.Provider value={tasksState}>
            <DocumentStateContext.Provider value={documentState}>
              {children}
            </DocumentStateContext.Provider>
          </TasksStateContext.Provider>
        </ActiveWorkspaceContext.Provider>
      </WorkspaceScopeContext.Provider>
    </ClientConnectionProvider>
  );

  const resolvedTasks = () => currentTasks ?? (current ? [current] : []);
  const view = render(providers(<Probe current={current} liveTasks={resolvedTasks()} />));
  function rerender(): void {
    view.rerender(providers(<Probe current={current} liveTasks={resolvedTasks()} />));
  }
  return {
    feedback,
    connection,
    getController: (): Controller => {
      if (!latest) {
        throw new Error("Controller did not render.");
      }
      return latest;
    },
    replaceTask: (next: TaskCard): void => {
      current = next;
      currentTasks = null;
      rerender();
    },
    setTasks: (next: TaskCard[]): void => {
      currentTasks = next;
      rerender();
    },
    isOpen: (): boolean => isOpen,
    setOpen: (next: boolean): void => {
      isOpen = next;
      rerender();
    },
    setOpenWorkspaces: (next: WorkspaceRecord[]): void => {
      workspaceScope = scopeOf(next);
      rerender();
    },
    setActiveWorkspace: (next: ActiveWorkspace | null): void => {
      activeWorkspaceState = activeWorkspaceOf(next);
      rerender();
    },
    setTasksAreCurrent: (next: boolean): void => {
      tasksState = tasksStateOf(next);
      rerender();
    },
    unmount: view.unmount,
  };
};
