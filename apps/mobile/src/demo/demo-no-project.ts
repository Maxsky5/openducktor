import { repoConfigSchema, type WorkspaceFileTreeRefreshResult } from "@openducktor/contracts";
import { UNUSED_NO_PROJECT_WORKSPACE } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { createDemoRepository } from "./demo-repository";
import type { DemoWorkspace } from "./demo-world";

const SESSION_FOLDERS = "/Users/sam/.openducktor/session-folders";
/** The demo repository needs a branch. No view shows it. */
const defaultTargetBranch = { branch: "main" };

/**
 * No project, without a session. Each session folder is a checkout of one empty demo repository,
 * which keeps its files. The host lists the workspace after the first launch.
 */
export const createDemoNoProject = (): DemoWorkspace => ({
  record: UNUSED_NO_PROJECT_WORKSPACE,
  repoConfig: repoConfigSchema.parse({
    workspaceId: UNUSED_NO_PROJECT_WORKSPACE.workspaceId,
    workspaceName: UNUSED_NO_PROJECT_WORKSPACE.workspaceName,
    environment: {},
    checkouts: [],
    defaultTargetBranch,
  }),
  repository: createDemoRepository({
    repoPath: SESSION_FOLDERS,
    targetBranch: defaultTargetBranch.branch,
    files: new Map(),
  }),
  tasks: new Map(),
  issues: [],
  actionOutput: new Map(),
  worktreeRoot: SESSION_FOLDERS,
  defaultTargetBranch,
});

/** The files of a session folder, as the host lists a folder without Git. */
export const withoutGit = (tree: WorkspaceFileTreeRefreshResult): WorkspaceFileTreeRefreshResult =>
  tree.kind === "snapshot"
    ? {
        ...tree,
        context: {
          ...tree.context,
          gitDirectory: null,
          branch: null,
          head: null,
          targetBranch: null,
        },
        entries: tree.entries.map((entry) => ({ ...entry, gitStatus: null })),
      }
    : tree;
