import {
  isNoProjectWorkspace,
  NO_PROJECT_WORKSPACE_ID,
  NO_PROJECT_WORKSPACE_NAME,
  type WorkspaceRecord,
  type WorkspaceRef,
} from "@openducktor/contracts";

/**
 * False for No project, whose sessions work in their own folders. Git, pull requests, worktrees, and
 * runner links need a repository. A repository workspace without a checkout still has one.
 */
export const hasRepository = ({ workspaceId }: WorkspaceRef): boolean =>
  !isNoProjectWorkspace(workspaceId);

/** False for No project. Tasks, Kanban, and issue imports need a task board. */
export const hasTaskBoard = ({ workspaceId }: WorkspaceRef): boolean =>
  !isNoProjectWorkspace(workspaceId);

/** False for No project. The user cannot rename, close, or remove it, or change its tile. */
export const isEditableWorkspace = ({ workspaceId }: WorkspaceRef): boolean =>
  !isNoProjectWorkspace(workspaceId);

/** The text for a workspace in a view that knows only its ID. The ID of No project is not for users. */
export const workspaceIdLabel = ({ workspaceId }: WorkspaceRef): string =>
  isNoProjectWorkspace(workspaceId) ? NO_PROJECT_WORKSPACE_NAME : workspaceId;

/** No project before its first use. The workspace lists of the host do not have it then. */
export const UNUSED_NO_PROJECT_WORKSPACE: WorkspaceRecord = {
  workspaceId: NO_PROJECT_WORKSPACE_ID,
  workspaceName: NO_PROJECT_WORKSPACE_NAME,
  abbreviation: null,
  tileColor: null,
  isActive: false,
  checkouts: [],
};

/** True after the first use of No project, which adds it to the workspaces of the host. */
export const hasNoProject = (workspaces: readonly WorkspaceRef[]): boolean =>
  workspaces.some(({ workspaceId }) => isNoProjectWorkspace(workspaceId));

/** False for No project before its first use. The host then has no session and no live stream of it. */
export const hasSavedLists = (workspace: WorkspaceRef, isNoProjectListed: boolean): boolean =>
  isNoProjectListed || hasRepository(workspace);

/**
 * The workspaces that can own saved client state. They always include No project, which can have
 * drafts before its first use.
 */
export const knownWorkspaceIds = (workspaceIds: Iterable<string>): Set<string> =>
  new Set([NO_PROJECT_WORKSPACE_ID, ...workspaceIds]);

/** The open workspace with this ID. No project is found also before its first use. */
export const findSessionWorkspace = (
  workspaces: readonly WorkspaceRecord[],
  workspaceId: string,
): WorkspaceRecord | undefined =>
  workspaces.find((workspace) => workspace.workspaceId === workspaceId) ??
  (isNoProjectWorkspace(workspaceId) ? UNUSED_NO_PROJECT_WORKSPACE : undefined);
