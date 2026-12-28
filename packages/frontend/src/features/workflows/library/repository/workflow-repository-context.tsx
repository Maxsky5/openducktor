import { useRunners } from "@openducktor/frontend-core/queries/runners";
import { runnerBlockReason } from "@openducktor/frontend-core/connection/runner-selection";
import type {
  WorkflowLibraryEntry,
  WorkflowRepositoryVersions,
  WorkspaceRecord,
} from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  type SharedRepoSettingsReviewRead,
  useSharedRepoSettingsReviews,
} from "@openducktor/frontend-core/queries/shared-repo-files";
import { workflowRepositoryVersionsQueryOptions } from "@openducktor/frontend-core/queries/workflow-library";
import { type UseQueryResult, useQueries } from "@tanstack/react-query";
import {
  createContext,
  type PropsWithChildren,
  type ReactElement,
  useContext,
  useMemo,
  useState,
} from "react";
import { useDialogPresence } from "@/components/ui/dialog";
import { useWorkspaceState } from "@/state";
import { type RepositoryImport, RepositoryImportDialog } from "./repository-import-dialog";
import {
  type RepositoryWorkflowRemoval,
  RepositoryWorkflowRemoveConfirm,
} from "./repository-workflow-confirm";
import {
  buildWorkflowRepositories,
  scopeOf,
  type WorkflowRepositoriesModel,
  type WorkspaceFilesRead,
  type WorkspaceRepository,
  workflowsToCompare,
} from "./workflow-repository-model";

/** The workflow files of every open workspace, and their commands. */
export type WorkflowRepositories = WorkflowRepositoriesModel & {
  readonly repositories: readonly WorkspaceRepository[];
  /** The failure of a read of the published versions, which tells older and changed files apart. */
  readonly compareError: string | null;
  /** Reads again the reviews that failed. */
  readonly retryFailed: () => void;
  /** Opens the confirmation of a removal. */
  readonly confirmRemoval: (request: RepositoryWorkflowRemoval) => void;
  /** Opens the import of a repository file: as the draft of its library workflow, or as a new one. */
  readonly importFile: (request: RepositoryImport) => void;
};

const WorkflowRepositoriesContext = createContext<WorkflowRepositories | null>(null);

/** The workflow files of every open workspace. Null on a host without the shared files. */
export const useWorkflowRepositories = (): WorkflowRepositories | null =>
  useContext(WorkflowRepositoriesContext);

const readOf = ({ data, error }: SharedRepoSettingsReviewRead): WorkspaceFilesRead => {
  if (error) return { status: "error", message: errorMessage(error) };
  if (data) return { status: "ready", review: data };
  return { status: "pending" };
};

/** The versions of each read in query order, and the first failure. Keeps its identity until a read changes. */
const combineVersions = (results: readonly UseQueryResult<WorkflowRepositoryVersions>[]) => ({
  versions: results.map(({ data }) => data),
  error: results.find(({ error }) => error !== null)?.error ?? null,
});

/**
 * Reads the shared files of every open workspace in parallel, one review each, and the revisions
 * of the published versions of each workflow that a repository has, one read per workflow, to tell
 * older and changed files apart.
 */
function WorkflowRepositoriesReader({
  workspaces,
  entries,
  children,
}: PropsWithChildren<{
  workspaces: readonly WorkspaceRecord[];
  entries: readonly WorkflowLibraryEntry[];
}>): ReactElement {
  // The dialog keeps its last removal while it closes.
  const [removal, setRemoval] = useState<RepositoryWorkflowRemoval | null>(null);
  const [removing, setRemoving] = useState(false);
  // The import dialog keeps its last request while it closes.
  const [imported, setImported] = useState<RepositoryImport | null>(null);
  const [importing, setImporting] = useState(false);
  const importMounted = useDialogPresence(importing);
  const runners = useRunners();
  const rows = useMemo(
    () =>
      workspaces.flatMap((workspace) =>
        workspace.checkouts.map((binding) => {
          const { runnerId } = binding;
          const owner = runners.data?.runners.find((row) => row.runnerId === runnerId);
          const workspaceName =
            workspace.checkouts.length > 1 || owner?.kind === "remote"
              ? `${workspace.workspaceName} · ${owner?.displayName ?? runnerId}`
              : workspace.workspaceName;
          return {
            workspace: { ...workspace, workspaceName, checkouts: [binding] },
            unavailable:
              runners.error?.message ?? runnerBlockReason(runners.data, runnerId, workspace),
          };
        }),
      ),
    [workspaces, runners.data, runners.error],
  );
  const scopes = useMemo(
    () => rows.flatMap((row) => (row.unavailable ? [] : [scopeOf(row.workspace)])),
    [rows],
  );
  const reviews = useSharedRepoSettingsReviews(scopes);
  const repositories = useMemo(() => {
    let index = 0;
    return rows.map(({ workspace, unavailable }): WorkspaceRepository => ({
      workspace,
      read: unavailable
        ? runners.isPending
          ? { status: "pending" }
          : { status: "error", message: unavailable }
        : readOf(reviews[index++]!),
    }));
  }, [rows, reviews, runners.isPending]);
  const compared = useMemo(
    () => workflowsToCompare(entries, repositories),
    [entries, repositories],
  );
  const compareQueries = useMemo(
    () => compared.map((workflowId) => workflowRepositoryVersionsQueryOptions(workflowId)),
    [compared],
  );
  const published = useQueries({
    queries: compareQueries,
    combine: combineVersions,
  });
  const value = useMemo((): WorkflowRepositories => {
    const versionsByWorkflowId = new Map(
      compared.flatMap((workflowId, index) => {
        const versions = published.versions[index];
        return versions === undefined ? [] : [[workflowId, versions] as const];
      }),
    );
    return {
      ...buildWorkflowRepositories({ entries, repositories, versionsByWorkflowId }),
      repositories,
      compareError: published.error ? errorMessage(published.error) : null,
      retryFailed: () => {
        for (const review of reviews) if (review.error) void review.refetch();
      },
      confirmRemoval: (request: RepositoryWorkflowRemoval) => {
        setRemoval(request);
        setRemoving(true);
      },
      importFile: (request: RepositoryImport) => {
        setImported(request);
        setImporting(true);
      },
    };
  }, [entries, repositories, compared, published, reviews]);
  return (
    <WorkflowRepositoriesContext value={value}>
      {children}
      <RepositoryWorkflowRemoveConfirm
        request={removal}
        open={removing}
        onClose={() => setRemoving(false)}
      />
      {importMounted && imported ? (
        <RepositoryImportDialog
          request={imported}
          open={importing}
          onClose={() => setImporting(false)}
        />
      ) : null}
    </WorkflowRepositoriesContext>
  );
}

/**
 * The workflow files of every open workspace for the Workflows list. It reads nothing on a host
 * that cannot read the shared files of a checkout.
 */
export function WorkflowRepositoriesProvider({
  available,
  entries,
  children,
}: PropsWithChildren<{
  available: boolean;
  entries: readonly WorkflowLibraryEntry[];
}>): ReactElement {
  const { workspaces } = useWorkspaceState();
  if (!available) return <>{children}</>;
  return (
    <WorkflowRepositoriesReader workspaces={workspaces} entries={entries}>
      {children}
    </WorkflowRepositoriesReader>
  );
}
