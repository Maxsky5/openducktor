import {
  ABSENT_FILE_REVISION,
  type RepoSharedSettingsReview,
  sharedWorkflowFilePath,
  type WorkflowLibraryEntry,
  type WorkspaceRecord,
  type RunnerWorkspaceRef,
} from "@openducktor/contracts";
import { runnerWorkspaceKey } from "@openducktor/core";

export type RepositoryWorkflowFile = RepoSharedSettingsReview["workflows"][number];

/** A file that OpenDucktor could read, so a save or a removal can name its revision. */
export type RemovableWorkflowFile = Exclude<RepositoryWorkflowFile, { state: "unreadable" }>;

/** The parts of a review of the shared files that the Workflows page reads. */
type WorkflowFilesReview = Pick<RepoSharedSettingsReview, "trust" | "workflows">;

/** The read of the shared files of one workspace. */
export type WorkspaceFilesRead =
  | { readonly status: "pending" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly review: WorkflowFilesReview };

/** An open workspace and the read of its shared files. */
export type WorkspaceRepository = {
  readonly workspace: WorkspaceRecord;
  readonly read: WorkspaceFilesRead;
};

/**
 * The revision of the file of each published version of a workflow, newest first, as
 * `workflow_repository_versions` gives it. A save of a version writes a file with that revision.
 */
export type PublishedFileRevisions = readonly {
  readonly version: number;
  readonly revision: string;
}[];

/**
 * What a valid repository file holds, against the published versions of its library workflow:
 * the latest version, an earlier version, or a text that no version has.
 */
export type FileStanding =
  | { readonly kind: "latest" }
  | { readonly kind: "older"; readonly version: number }
  | { readonly kind: "changed" };

/**
 * The standing of a file. A file records no version, so the rule compares the revision of the file
 * (the SHA-256 of its bytes) with the revision of the file of each published version, which the
 * host gives in one read per workflow. Equal to the latest version: latest. Equal to an earlier
 * version: older. Equal to none: changed, such as by a teammate. A file bundles the custom roles
 * of the library, so a role change in the library also makes the file read as changed.
 */
export const standingOf = (revision: string, versions: PublishedFileRevisions): FileStanding => {
  const index = versions.findIndex((published) => published.revision === revision);
  if (index === 0) return { kind: "latest" };
  if (index > 0) return { kind: "older", version: versions[index]!.version };
  return { kind: "changed" };
};

/** The state of the file of one library workflow in one workspace. */
type WorkflowCopyState =
  | { readonly kind: "reading" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "absent" }
  /**
   * `standing` is null while the published versions read, and for a workflow without a published
   * version, which has no version to compare.
   */
  | {
      readonly kind: "saved";
      readonly file: Extract<RepositoryWorkflowFile, { state: "valid" }>;
      readonly standing: FileStanding | null;
    }
  | {
      readonly kind: "problem";
      readonly file: Exclude<RepositoryWorkflowFile, { state: "valid" }>;
    };

/** A library workflow in one workspace. `trusted` is null until the review reads. */
export type WorkspaceWorkflowState = {
  readonly workspace: WorkspaceRecord;
  readonly trusted: boolean | null;
  readonly copy: WorkflowCopyState;
};

/** A workflow file of a workspace without a library workflow, such as the workflow of a teammate. */
export type RepositoryOnlyWorkflow = {
  readonly workspace: WorkspaceRecord;
  readonly trusted: boolean;
  readonly file: RepositoryWorkflowFile;
};

export type WorkflowRepositoriesModel = {
  /** The state of a custom workflow in each workspace, in workspace order. */
  readonly statesOf: (workflowId: string) => readonly WorkspaceWorkflowState[];
  /** Whether the workspace has a file of the custom workflow, published or still a draft. */
  readonly hasFile: (workflowId: string, workspaceId: string) => boolean;
  /** The files without a library workflow, in workspace order, then in folder order. */
  readonly repositoryOnly: readonly RepositoryOnlyWorkflow[];
};

/** Each repository row represents one checkout, including a binding whose runner is offline. */
export function scopeOf(workspace: WorkspaceRecord): RunnerWorkspaceRef {
  const [binding] = workspace.checkouts;
  if (!binding || workspace.checkouts.length !== 1)
    throw new Error("Select one checkout for repository workflow files.");
  return { workspaceId: workspace.workspaceId, runnerId: binding.runnerId };
}

export const checkoutKey = (workspace: WorkspaceRecord) => runnerWorkspaceKey(scopeOf(workspace));

/** Whether a save can write a library workflow to a repository: custom, with a published version. */
const isShareable = (entry: WorkflowLibraryEntry): boolean =>
  entry.source === "custom" && entry.latestVersion !== null;

/**
 * Matches each file of a review to the custom library workflow whose file is at that path, which
 * is the path that a save writes. A file of a custom workflow gets its repository state, also the
 * file of a draft without a published version, such as a workflow just added to the library. The
 * other files, also one with the ID of a built-in workflow, have no library workflow and show as
 * repository-only rows.
 */
const matchFiles = (entries: readonly WorkflowLibraryEntry[], review: WorkflowFilesReview) => {
  const idByPath = new Map(
    entries
      .filter(({ source }) => source === "custom")
      .map(({ id }) => [sharedWorkflowFilePath(id), id] as const),
  );
  const byWorkflowId = new Map<string, RepositoryWorkflowFile>();
  const others: RepositoryWorkflowFile[] = [];
  for (const file of review.workflows) {
    const workflowId = idByPath.get(file.path);
    if (workflowId === undefined) others.push(file);
    else byWorkflowId.set(workflowId, file);
  }
  return { byWorkflowId, others };
};

const isTrusted = (review: WorkflowFilesReview): boolean =>
  review.trust === "trusted" || review.trust === "commands_changed";

/**
 * The shareable workflows with a valid file in at least one repository. Only these need the
 * revisions of their published versions, to tell an older file from a changed one.
 */
export const workflowsToCompare = (
  entries: readonly WorkflowLibraryEntry[],
  repositories: readonly WorkspaceRepository[],
): string[] => {
  const shareable = new Set(entries.filter(isShareable).map(({ id }) => id));
  const ids = new Set<string>();
  for (const { read } of repositories) {
    if (read.status !== "ready") continue;
    const { byWorkflowId } = matchFiles(entries, read.review);
    for (const [workflowId, file] of byWorkflowId)
      if (file.state === "valid" && shareable.has(workflowId)) ids.add(workflowId);
  }
  return [...ids].sort();
};

const copyState = (
  file: RepositoryWorkflowFile | undefined,
  versions: PublishedFileRevisions | undefined,
): WorkflowCopyState => {
  if (!file) return { kind: "absent" };
  if (file.state !== "valid") return { kind: "problem", file };
  return {
    kind: "saved",
    file,
    standing: versions === undefined ? null : standingOf(file.revision, versions),
  };
};

/**
 * The repository state of every library workflow in every open workspace, from the reviews of
 * their shared files and the published versions of each compared workflow (`standingOf`).
 */
export const buildWorkflowRepositories = ({
  entries,
  repositories,
  versionsByWorkflowId,
}: {
  readonly entries: readonly WorkflowLibraryEntry[];
  readonly repositories: readonly WorkspaceRepository[];
  /** The published versions of each compared workflow, once they read. */
  readonly versionsByWorkflowId: ReadonlyMap<string, PublishedFileRevisions>;
}): WorkflowRepositoriesModel => {
  const matched = repositories.map(({ workspace, read }) => ({
    workspace,
    read,
    files: read.status === "ready" ? matchFiles(entries, read.review) : null,
  }));
  const repositoryOnly = matched.flatMap(({ workspace, read, files }) =>
    read.status === "ready" && files
      ? files.others.map((file) => ({ workspace, trusted: isTrusted(read.review), file }))
      : [],
  );
  return {
    statesOf: (workflowId) =>
      matched.map(({ workspace, read, files }): WorkspaceWorkflowState => {
        if (read.status === "pending")
          return { workspace, trusted: null, copy: { kind: "reading" } };
        if (read.status === "error")
          return { workspace, trusted: null, copy: { kind: "failed", message: read.message } };
        return {
          workspace,
          trusted: isTrusted(read.review),
          copy: copyState(
            files?.byWorkflowId.get(workflowId),
            versionsByWorkflowId.get(workflowId),
          ),
        };
      }),
    hasFile: (workflowId, workspaceId) =>
      matched.some(
        ({ workspace, files }) =>
          workspace.workspaceId === workspaceId && files?.byWorkflowId.has(workflowId) === true,
      ),
    repositoryOnly,
  };
};

/** Whether the workspace has a file of the workflow, readable or not. */
export const hasCopy = ({ copy }: WorkspaceWorkflowState): boolean =>
  copy.kind === "saved" || copy.kind === "problem";

const standingKind = ({ copy }: WorkspaceWorkflowState): FileStanding["kind"] | null =>
  copy.kind === "saved" ? (copy.standing?.kind ?? null) : null;

/** Whether the file of the workspace matches no published version, such as after a teammate edit. */
export const isChangedInRepository = (state: WorkspaceWorkflowState): boolean =>
  standingKind(state) === "changed";

/** What the Repositories cell of a row shows. */
export type RepositoriesSummary = {
  /** The workspaces with a file of the workflow, in workspace order. */
  readonly workspaces: readonly WorkspaceRecord[];
  /** The workspaces whose file holds an earlier published version. */
  readonly olderCount: number;
  /** The workspaces whose file matches no published version. */
  readonly changedCount: number;
  /** The workspaces whose file tasks cannot use. */
  readonly problemCount: number;
  /** True while a review reads, so the cell cannot say "Not in a repository" yet. */
  readonly reading: boolean;
};

export const summarizeRepositories = (
  states: readonly WorkspaceWorkflowState[],
): RepositoriesSummary => ({
  workspaces: states.filter(hasCopy).map(({ workspace }) => workspace),
  olderCount: states.filter((state) => standingKind(state) === "older").length,
  changedCount: states.filter(isChangedInRepository).length,
  problemCount: states.filter(({ copy }) => copy.kind === "problem").length,
  reading: states.some(({ copy }) => copy.kind === "reading"),
});

/** The file that a removal deletes, when OpenDucktor could read it. */
export const removableFile = ({ copy }: WorkspaceWorkflowState): RemovableWorkflowFile | null => {
  if (copy.kind === "saved") return copy.file;
  if (copy.kind === "problem" && copy.file.state === "invalid") return copy.file;
  return null;
};

/**
 * The save of the latest published version in a workspace. It names the revision of the file that
 * the review read, or `ABSENT_FILE_REVISION` for a new file, so a file that changed since stops it.
 */
export const saveInput = (workflowId: string, version: number, state: WorkspaceWorkflowState) => ({
  scope: { workspaceId: state.workspace.workspaceId },
  runnerId: scopeOf(state.workspace).runnerId,
  workflowId,
  version,
  destinationRevision: removableFile(state)?.revision ?? ABSENT_FILE_REVISION,
});

/** The removal of a readable file. It names the revision of the review. */
export const removeInput = (
  state: Pick<WorkspaceWorkflowState, "workspace">,
  file: RemovableWorkflowFile,
) => ({
  scope: { workspaceId: state.workspace.workspaceId },
  runnerId: scopeOf(state.workspace).runnerId,
  path: file.path,
  expectedRevision: file.revision,
});

/**
 * Why the check box of a workspace cannot change: its files still read, the read failed, or
 * OpenDucktor cannot read its file of the workflow. Null when the user can change it.
 */
export const lockReason = ({ copy }: WorkspaceWorkflowState): string | null => {
  switch (copy.kind) {
    case "reading":
      return "The workflow files still read.";
    case "failed":
      return `OpenDucktor could not read the workflow files. ${copy.message}`;
    case "problem":
      return copy.file.state === "unreadable"
        ? `${copy.file.problem.message} ${copy.file.problem.nextAction}`
        : null;
    default:
      return null;
  }
};

/** The workspaces whose name or path contains the query, without case. */
export const filterRepositoryStates = (
  states: readonly WorkspaceWorkflowState[],
  query: string,
): readonly WorkspaceWorkflowState[] => {
  const needle = query.trim().toLowerCase();
  if (needle === "") return states;
  return states.filter(
    ({ workspace }) =>
      workspace.workspaceName.toLowerCase().includes(needle) ||
      (workspace.checkouts[0]?.checkout?.repoPath.toLowerCase().includes(needle) ?? false),
  );
};

/**
 * The workspaces with the file first, then the others, each by name. A kept order, such as the
 * order at the last Apply, comes first, so a row stays in place while its write changes its file.
 */
export const sortRepositoryStates = (
  states: readonly WorkspaceWorkflowState[],
  keptOrder: readonly string[] = [],
): WorkspaceWorkflowState[] => {
  const kept = (state: WorkspaceWorkflowState) => {
    const index = keptOrder.indexOf(checkoutKey(state.workspace));
    return index === -1 ? keptOrder.length : index;
  };
  return [...states].sort(
    (left, right) =>
      kept(left) - kept(right) ||
      Number(hasCopy(right)) - Number(hasCopy(left)) ||
      left.workspace.workspaceName.localeCompare(right.workspace.workspaceName),
  );
};

/** The rows of the list: library workflows, then the files without a library workflow. */
export type WorkflowRows<Entry extends WorkflowLibraryEntry> = {
  readonly entries: readonly Entry[];
  readonly repositoryOnly: readonly RepositoryOnlyWorkflow[];
};

/** The rows of the list under a workspace filter. Null shows every workspace. */
export const filterWorkflowRows = <Entry extends WorkflowLibraryEntry>({
  entries,
  model,
  workspaceId,
}: {
  readonly entries: readonly Entry[];
  readonly model: WorkflowRepositoriesModel;
  readonly workspaceId: string | null;
}): WorkflowRows<Entry> => {
  if (workspaceId === null) return { entries, repositoryOnly: model.repositoryOnly };
  return {
    entries: entries.filter((entry) => model.hasFile(entry.id, workspaceId)),
    repositoryOnly: model.repositoryOnly.filter(
      ({ workspace }) => workspace.workspaceId === workspaceId,
    ),
  };
};

/** The name of a file without its folder. */
export const workflowFileName = (file: RepositoryWorkflowFile): string =>
  file.path.slice(file.path.lastIndexOf("/") + 1);
