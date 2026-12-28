// The fictional workspaces of the product views and the app tour. Fieldnotes, the note app of the
// user sam, is the selected workspace of every view. The package exports this module as
// `./sample/workspace`.

export const WORKSPACE = "fieldnotes";

/** The folder of the repository on the computer of the user. */
export const REPOSITORY_PATH = `/Users/sam/code/${WORKSPACE}`;
/** The default worktree folder of the sample workspace. */
export const DEFAULT_WORKTREE_PATH = `/Users/sam/.openducktor/worktrees/${WORKSPACE}`;

/** The OpenDucktor folder in the home folder of the user. */
export const CONFIG_PATH = "/Users/sam/.openducktor";

/**
 * The open workspaces in the order of the workspace rail. Each tile shows the initials of its
 * name, as workspace-tile-appearance.ts derives them. Fieldnotes is the first and selected one.
 */
export const WORKSPACES = [
  { name: WORKSPACE, tile: "FI" },
  { name: "fable-api", tile: "FA" },
  { name: "design-system", tile: "DS" },
] as const;

export type WorkspaceName = (typeof WORKSPACES)[number]["name"];

/** The initials on the tile of the workspace `name`. */
export function workspaceTile(name: WorkspaceName): string {
  const workspace = WORKSPACES.find((item) => item.name === name);
  if (!workspace) throw new Error(`The sample has no workspace ${name}.`);
  return workspace.tile;
}

/** A task id of the workspace, as the product builds it from the first ten letters of its name. */
export function taskId(suffix: string, workspace: string = WORKSPACE): string {
  return `${workspace.slice(0, 10)}-${suffix}`;
}
