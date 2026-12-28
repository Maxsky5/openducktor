import { expect } from "bun:test";
import {
  TEST_RUNNER_ID,
  testWorkspaceRecordCheckouts,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import {
  agentRoleDefinitionSchema,
  type RepoSharedSettingsReview,
  type WorkflowLibrary,
  type WorkflowLibraryInputs,
  type WorkflowAvailability,
  type WorkflowImportPreview,
  type WorkflowPublishResult,
  type WorkflowRepositoryVersions,
  type WorkflowTaskMoveGroup,
  type WorkflowTaskUse,
  type WorkspaceRecord,
  type WorkspaceRef,
} from "@openducktor/contracts";
import { createWorkspaceRecordFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { workflowDocumentQueryOptions } from "@openducktor/frontend-core/queries/workflow-library";
import { workflowCatalogQueryOptions } from "@openducktor/frontend-core/queries/workflows";
import { BUILTIN_ROLES, newWorkflowDocument } from "@openducktor/workflows";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  createTaskWorkflowActionsFixture,
  createTasksStateFixture,
  createWorkspaceStateFixture,
} from "@/test-utils/shared-test-fixtures";
import { TaskWorkflowActionsContext } from "@openducktor/frontend-core/tasks/workflow/task-workflow-actions-context";
import { TasksStateContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { WorkspaceProviders } from "@/test-utils/workspace-providers";
import { AppToaster } from "@/components/layout/app-toaster";
import { SettingsModalContext } from "@/components/features/settings/settings-modal-context";
import type { SettingsModalOpenRequest } from "@/components/features/settings/use-settings-modal-requests";
import { WorkflowsPage } from "./workflows-page";

export const builtinRole = BUILTIN_ROLES[0]!;

export const library = ({
  reviewAvailability = { mode: "all" },
  defaultWorkflowId = "spec-plan-build",
  reviewLatestVersion = 2,
  ideaLatestVersion = null,
  ideaDraft = { problemCount: 0, warningCount: 3 },
}: {
  reviewAvailability?: WorkflowAvailability;
  defaultWorkflowId?: string;
  /** The check of a draft reads each published custom workflow from the catalog, which has none. */
  reviewLatestVersion?: number | null;
  ideaLatestVersion?: number | null;
  ideaDraft?: WorkflowLibrary["workflows"][number]["draft"];
} = {}): WorkflowLibrary => {
  return {
    workflows: [
      {
        id: "review-flow",
        name: "Review flow",
        states: [],
        transitionCount: 0,
        source: "custom",
        latestVersion: reviewLatestVersion,
        draft: { problemCount: 2, warningCount: 0 },
        availability: reviewAvailability,
      },
      {
        id: "spec-plan-build",
        name: "Spec, Plan, Build",
        states: [],
        transitionCount: 0,
        source: "builtin",
        latestVersion: null,
        draft: null,
        availability: { mode: "all" },
      },
      {
        id: "idea",
        name: "Idea",
        states: [],
        transitionCount: 0,
        source: "custom",
        latestVersion: ideaLatestVersion,
        draft: ideaDraft,
        availability: { mode: "all" },
      },
    ],
    roles: [
      {
        role: agentRoleDefinitionSchema.parse(builtinRole),
        source: "builtin",
        workflowIds: ["spec-plan-build", "review-flow"],
      },
    ],
    defaultWorkflowId,
  };
};

/** The workspace state of the page. A selection makes the workspace active, as the host does. */
function SwitchableWorkspace({
  initial,
  children,
}: {
  initial: ReturnType<typeof createWorkspaceStateFixture>;
  children: ReactNode;
}) {
  const [activeWorkspace, setActiveWorkspace] = useState(initial.activeWorkspace);
  const value = {
    ...initial,
    activeWorkspace,
    selectWorkspace: async (workspaceId: string) => {
      await initial.selectWorkspace(workspaceId);
      if (activeWorkspace) setActiveWorkspace({ ...activeWorkspace, workspaceId });
    },
  };
  return <WorkspaceProviders value={value}>{children}</WorkspaceProviders>;
}

/** The use of the review workflow: an open task of another repository, and a closed task. */
export const otherRepoUse: WorkflowTaskUse = {
  openTasks: [
    {
      workspaceId: "other-repo",
      repoName: "Other repo",
      tasks: [
        {
          taskId: "TASK-7",
          title: "Fix the login",
          version: 2,
          issueType: { id: "bug", label: "Bug" },
          state: { id: "open", label: "Backlog" },
        },
      ],
    },
  ],
  closedTaskCount: 1,
};

/** The workspace of the fixture. */
const FIXTURE_SCOPE: WorkspaceRef = { workspaceId: "workspace-1" };

/** The repository folder of each workspace of the fixture. */
const repoPathOf = (scope: WorkspaceRef): string =>
  scope.workspaceId === "workspace-2" ? "/team" : "/repo";

/** The review of the shared files of a workspace: no settings file, and `workflows`. */
const repositoryReview = (
  workflows: RepoSharedSettingsReview["workflows"] = [],
  trust: RepoSharedSettingsReview["trust"] = "trusted",
  scope: WorkspaceRef = FIXTURE_SCOPE,
): RepoSharedSettingsReview => ({
  workspaceId: scope.workspaceId,
  runnerId: TEST_RUNNER_ID,
  repoPath: repoPathOf(scope),
  settingsPath: `${repoPathOf(scope)}/.openducktor.json`,
  workflowsPath: `${repoPathOf(scope)}/.openducktor/workflows`,
  trust,
  reviewRevision: "review-1",
  settings: { state: "missing", revision: "absent" },
  commands: { digest: null, items: [] },
  workflows,
  overrides: {},
  local: {},
  effective: {
    environment: {},
    defaultTargetBranch: { remote: "origin", branch: "main" },
    branchPrefix: "odt",
    agentDefaults: {},
    promptOverrides: {},
    promptAppends: {},
    actions: { items: [], defaultActionId: null },
    hooks: { beforeWorktreeRemoval: [] },
    worktreeCopyPaths: [],
  },
  sources: [],
  blocked: null,
  inactive: [],
});

/** The host commands of the shared workflow files of the checkouts. */
export type RepositoryCommands = {
  workspaceGetSharedRepoSettings?: (scope: WorkspaceRef) => Promise<RepoSharedSettingsReview>;
  /** The revisions of the published versions, which tell older and changed files apart. */
  workflowRepositoryVersions?: (
    input: WorkflowLibraryInputs["workflow_repository_versions"],
  ) => Promise<WorkflowRepositoryVersions>;
  workflowImportPreview?: (
    input: WorkflowLibraryInputs["workflow_import_preview"],
  ) => Promise<WorkflowImportPreview>;
  workflowImportCommit?: (
    input: WorkflowLibraryInputs["workflow_import_commit"],
  ) => Promise<{ workflowId: string }>;
  workflowRepositorySave?: (
    input: WorkflowLibraryInputs["workflow_repository_save"],
  ) => Promise<{ path: string; revision: string }>;
  workflowRepositoryRemove?: (
    input: WorkflowLibraryInputs["workflow_repository_remove"],
  ) => Promise<void>;
};

/** The path of the page, so a test sees where an action leads. */
function LocationProbe() {
  return <output aria-label="Location">{useLocation().pathname}</output>;
}

/** The path that the page shows now. */
export const currentPath = () => screen.getByRole("status", { name: "Location" }).textContent;

export const renderPage = ({
  withWorkspace,
  workflowAvailabilitySet = async () => {},
  workflowDefaultSet = async () => {},
  workflowPublish = async () => ({ outcome: "published", version: 1 }),
  workflowTaskMovesGet = async () => [],
  builtinOnly = false,
  taskUse = { openTasks: [], closedTaskCount: 0 },
  workflowTaskUseGet = async () => taskUse,
  deleteHeld,
  libraryOptions = {},
  tasksState = createTasksStateFixture(),
  workflowActions = createTaskWorkflowActionsFixture(),
  selectWorkspace = async () => {},
  workspaces,
  sharedFiles = false,
  repository = {},
  openSettings = () => {},
  withToaster = false,
}: {
  /** The shared workflow files of each repository. By default they have none. */
  repository?: RepositoryCommands;
  openSettings?: (request?: SettingsModalOpenRequest) => void;
  withWorkspace: boolean;
  /**
   * True for a host that reads and writes the shared files of a checkout. Off by default, as on an
   * older remote host, so the other page tests read no repository.
   */
  sharedFiles?: boolean;
  builtinOnly?: boolean;
  workflowAvailabilitySet?: (
    input: WorkflowLibraryInputs["workflow_availability_set"],
  ) => Promise<void>;
  workflowDefaultSet?: (input: WorkflowLibraryInputs["workflow_default_set"]) => Promise<void>;
  workflowPublish?: (
    input: WorkflowLibraryInputs["workflow_publish"],
  ) => Promise<WorkflowPublishResult>;
  workflowTaskMovesGet?: () => Promise<WorkflowTaskMoveGroup[]>;
  libraryOptions?: Parameters<typeof library>[0];
  /** The tasks that use the published workflow. */
  taskUse?: WorkflowTaskUse;
  workflowTaskUseGet?: () => Promise<WorkflowTaskUse>;
  /** The host deletes a workflow only when this resolves. */
  deleteHeld?: Promise<void>;
  tasksState?: ReturnType<typeof createTasksStateFixture>;
  workflowActions?: ReturnType<typeof createTaskWorkflowActionsFixture>;
  selectWorkspace?: (workspaceId: string) => Promise<void>;
  /** The open repositories. The fixture has one by default. */
  workspaces?: WorkspaceRecord[];
  /** Shows the toasts of the page. */
  withToaster?: boolean;
}) => {
  // The host forgets a deleted workflow, as the library reads it next.
  const deleted = new Set<string>();
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      hasCapability: () => sharedFiles,
      client: {
        workflowLibraryList: async () => {
          const value = library(libraryOptions);
          const kept = value.workflows.filter(
            ({ id, source }) => !deleted.has(id) && (!builtinOnly || source === "builtin"),
          );
          return { ...value, workflows: kept };
        },
        workflowDelete: async ({ workflowId }) => {
          await deleteHeld;
          deleted.add(workflowId);
        },
        workflowAvailabilitySet,
        workflowDefaultSet,
        workflowPublish,
        workflowTaskMovesGet,
        workflowVersionsList: async () => [
          {
            version: 2,
            publishedAt: "2026-11-01T10:00:00Z",
            taskCount:
              taskUse.closedTaskCount +
              taskUse.openTasks.reduce((sum, group) => sum + group.tasks.length, 0),
          },
        ],
        workflowTaskUseGet,
        // A new workflow, whose check warns that no transition leaves Backlog.
        workflowDocumentGet: async ({ workflowId }) => ({
          workflowId,
          source: "custom",
          kind: "draft",
          version: null,
          latestVersion: null,
          draftUpdatedAtMs: 1,
          document: newWorkflowDocument(workflowId, workflowId),
        }),
        workspaceGetSharedRepoSettings: async (scope: WorkspaceRef) =>
          repositoryReview([], "trusted", scope),
        ...repository,
      },
    }),
  });
  // A dialog that opens while the draft check reads holds its loader for `MINIMUM_LOADER_MS`,
  // which these tests do not cover. So the reads of the check finish before a dialog opens.
  void connection.queryClient.ensureQueryData(workflowCatalogQueryOptions());
  for (const workflowId of ["idea", "review-flow"])
    void connection.queryClient.ensureQueryData(workflowDocumentQueryOptions(workflowId, null));
  const overrides: Parameters<typeof createWorkspaceStateFixture>[0] = withWorkspace
    ? { selectWorkspace }
    : { activeWorkspace: null };
  if (workspaces) overrides.workspaces = workspaces;
  const workspace = createWorkspaceStateFixture(overrides);
  return render(
    <QueryProvider connection={connection}>
      <SettingsModalContext value={{ openSettings }}>
        <SwitchableWorkspace initial={workspace}>
          <TasksStateContext value={tasksState}>
            <TaskWorkflowActionsContext value={workflowActions}>
              <MemoryRouter>
                <WorkflowsPage />
                <LocationProbe />
                {withToaster ? <AppToaster /> : null}
              </MemoryRouter>
            </TaskWorkflowActionsContext>
          </TasksStateContext>
        </SwitchableWorkspace>
      </SettingsModalContext>
    </QueryProvider>,
  );
};

export const rows = () =>
  within(screen.getByRole("region", { name: "Workflow list" })).getAllByRole("listitem");

/** Opens the "…" menu of a row and returns its command by label. */
export const menuCommand = async (rowName: string, command: string) => {
  const trigger = await screen.findByRole("button", { name: `Actions for ${rowName}` });
  fireEvent.keyDown(trigger, { key: "Enter" });
  await screen.findByRole("menu");
  return screen.queryByRole("menuitem", { name: command });
};

/** Opens Publish from the menu of Idea, whose draft has warnings, once its check is done. */
export const openIdeaPublish = async () => {
  fireEvent.click((await menuCommand("Idea", "Publish"))!);
  const dialog = await screen.findByRole("dialog", { name: "Publish the draft" });
  const publish = await within(dialog).findByRole("button", { name: "Publish anyway" });
  await waitFor(() => expect(publish.hasAttribute("disabled")).toBe(false));
  return { dialog, publish };
};

export const closeMenu = () =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

// The shared workflow files of two repositories: "OpenDucktor" and "Team repo".

export type WorkflowFile = RepoSharedSettingsReview["workflows"][number];

export const mine = { workspaceId: "workspace-1" };
export const team = { workspaceId: "workspace-2" };
const workspaces = [
  createWorkspaceRecordFixture({
    ...mine,
    workspaceName: "OpenDucktor",
    checkouts: testWorkspaceRecordCheckouts("/repo"),
  }),
  createWorkspaceRecordFixture({
    ...team,
    workspaceName: "Team repo",
    isActive: false,
    checkouts: testWorkspaceRecordCheckouts("/team"),
  }),
];

/** The file of review flow with a revision: `rev-2` and `rev-1` are its published versions. */
export const reviewFlowFile = (revision: string): WorkflowFile => ({
  state: "valid",
  path: ".openducktor/workflows/review-flow.workflow.yaml",
  authoredWorkflowId: "review-flow",
  workflowId: "repository:workspace-2:review-flow",
  label: "Review flow",
  text: "formatVersion: 1\n",
  revision,
  roles: [],
});

/** The published versions of review flow, newest first. */
export const publishedVersions = async () => [
  { version: 2, revision: "rev-2" },
  { version: 1, revision: "rev-1" },
];

export const teammateFile: WorkflowFile = {
  state: "valid",
  path: ".openducktor/workflows/bug-flow.workflow.yaml",
  authoredWorkflowId: "bug-flow",
  workflowId: "repository:workspace-2:bug-flow",
  label: "Bug flow",
  text: "workflow:\n  id: bug-flow\n",
  revision: "bug-file-1",
  roles: [],
};

export const brokenFile: WorkflowFile = {
  state: "invalid",
  path: ".openducktor/workflows/broken.workflow.yaml",
  text: "not: [a workflow",
  revision: "broken-file-1",
  problem: {
    path: ".openducktor/workflows/broken.workflow.yaml",
    message: "The file is not YAML.",
    nextAction: "Correct the file.",
  },
};

/** The team repository has `files`, and the other repository has none. */
export const teamFiles =
  (files: WorkflowFile[], trust: RepoSharedSettingsReview["trust"] = "trusted") =>
  async (scope: WorkspaceRef) =>
    repositoryReview(scope.workspaceId === team.workspaceId ? files : [], trust, scope);

export const renderRepositories = (
  repository: RepositoryCommands,
  options: Partial<Parameters<typeof renderPage>[0]> = {},
) => renderPage({ withWorkspace: true, sharedFiles: true, workspaces, repository, ...options });

export const openRepositories = async (name: string) => {
  fireEvent.click(
    await screen.findByRole("button", { name: new RegExp(`^Repositories of ${name}`) }),
  );
  return screen.findByRole("dialog");
};

/**
 * Clicks a control that closes the list or the dialog. Radix gives the focus back to the trigger
 * in a timer, and the trigger opens its tooltip after the tooltip delay. The wait ends when the
 * tooltip shows, so each of these updates runs in act.
 */
export const clickAndSettle = async (target: HTMLElement) => {
  fireEvent.click(target);
  await screen.findByRole("tooltip");
};
