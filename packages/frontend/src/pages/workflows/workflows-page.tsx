import {
  REMOTE_SHARED_REPO_FILES_CAPABILITY,
  type WorkflowLibraryEntry,
} from "@openducktor/contracts";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { workflowLibraryQueryOptions } from "@openducktor/frontend-core/queries/workflow-library";
import { workflowCatalogQueryOptions } from "@openducktor/frontend-core/queries/workflows";
import { useQuery } from "@tanstack/react-query";
import { FileDown, Plus } from "lucide-react";
import { type ReactElement, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useDialogPresence } from "@/components/ui/dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EmptyWorkflowsCard } from "@/features/workflows/library/empty-workflows-card";
import { ImportWorkflowDialog } from "@/features/workflows/library/import-workflow-dialog";
import { NewWorkflowDialog } from "@/features/workflows/library/new-workflow-dialog";
import { useRoleDialogs } from "@/features/workflows/library/use-role-dialogs";
import { type RowDialogKind, useRowDialog } from "@/features/workflows/library/use-row-dialog";
import { WorkflowList } from "@/features/workflows/library/workflow-list";
import { RepositoryWorkflowsNotices } from "@/features/workflows/library/repository/workflow-repository-cells";
import { WorkflowRepositoriesProvider } from "@/features/workflows/library/repository/workflow-repository-context";
import { WorkspacePicker } from "@/components/features/workspace-picker/workspace-picker";
import { useWorkspaceState } from "@/state";
import { useOpenTask } from "@/features/workflows/library/use-open-task";
import { WorkflowRowDialogs } from "@/features/workflows/library/workflow-row-dialogs";
import { WorkflowRolesSection } from "@/features/workflows/library/workflow-roles-section";
import { useDuplicateWorkflow } from "@/features/workflows/use-duplicate-workflow";
import { useSetDefaultWorkflow } from "@/features/workflows/use-workflow-library-commands";
import { workflowPath } from "@/features/workflows/workflow-routes";
import { workflowEditorPageLoader } from "@/pages";

/** The title, what the page sets, Import, and New workflow. */
function WorkflowsPageHeader({
  onImport,
  onCreate,
}: {
  onImport: () => void;
  onCreate: () => void;
}): ReactElement {
  return (
    // The buttons stay at the right. The description wraps on a narrow page instead.
    <header className="electron-titlebar-safe-area flex items-start justify-between gap-4">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h1 className="text-xl font-semibold tracking-tight">Workflows</h1>
        <p className="text-sm text-muted-foreground">
          A workflow sets the board columns of a task and how it moves between them.
        </p>
      </div>
      <div className="flex shrink-0 gap-2">
        <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={onImport}>
          <FileDown className="size-3.5" />
          Import
        </Button>
        <Button type="button" size="sm" className="gap-1.5" onClick={onCreate}>
          <Plus className="size-3.5" />
          New workflow
        </Button>
      </div>
    </header>
  );
}

/** One row of the workflow list while it loads: its tile, its name, and its board strip. */
function SkeletonRow(): ReactElement {
  return (
    <div className="flex items-center gap-3 px-4 py-3.5">
      <div className="size-9 rounded-lg bg-muted" />
      <div className="flex flex-col gap-2">
        <div className="h-3.5 w-40 rounded-md bg-muted" />
        <div className="h-3 w-72 rounded-md bg-muted" />
      </div>
    </div>
  );
}

/** The workflow list while it loads, in its own shape, or the reason it could not load. */
function LibraryReadState({
  pending,
  error,
}: {
  pending: boolean;
  error: Error | null;
}): ReactElement | null {
  if (error)
    return (
      <Alert variant="destructive">
        <AlertDescription>The workflows could not load. {errorMessage(error)}</AlertDescription>
      </Alert>
    );
  if (!pending) return null;
  return (
    <div
      role="status"
      aria-label="Reading workflows"
      className="animate-pulse divide-y divide-border overflow-hidden rounded-lg border border-border bg-card"
    >
      <div className="h-9 bg-muted/40" />
      <SkeletonRow />
      <SkeletonRow />
      <SkeletonRow />
    </div>
  );
}

/**
 * The workspace filter of the list. The page keeps it, and a closed workspace shows every
 * workspace again.
 */
function useWorkspaceFilter() {
  const { workspaces } = useWorkspaceState();
  const [chosen, setChosen] = useState<string | null>(null);
  const workspaceId = workspaces.some((workspace) => workspace.workspaceId === chosen)
    ? chosen
    : null;
  return { workspaces, workspaceId, setWorkspaceId: setChosen };
}

/**
 * The workflows and workflow roles of the host, for every repository: the selected repository
 * changes nothing here. Each workflow sets the repositories that can use it, and a filter shows
 * the workflows of the repository of one workspace.
 */
export function WorkflowsPage(): ReactElement {
  const query = useQuery(workflowLibraryQueryOptions());
  const library = query.data;
  // A user here opens a workflow next, so its editor code and catalog load now.
  useEffect(() => workflowEditorPageLoader.preload(), []);
  useQuery(workflowCatalogQueryOptions());
  // An older remote host cannot read or write the shared files of a checkout.
  const sharingAvailable = useHostCapability(REMOTE_SHARED_REPO_FILES_CAPABILITY);
  const filter = useWorkspaceFilter();
  const workspaceFilter = sharingAvailable ? filter.workspaceId : null;
  const setDefault = useSetDefaultWorkflow();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const workflowList = useRef<HTMLElement>(null);
  const rowDialog = useRowDialog<RowDialogKind, WorkflowLibraryEntry>(workflowList);
  const openTask = useOpenTask();
  const { duplicate, duplicatingId } = useDuplicateWorkflow();
  const newMounted = useDialogPresence(creating);
  const importMounted = useDialogPresence(importing);
  const roleSection = useRef<HTMLElement>(null);
  const roleDialogs = useRoleDialogs(library?.roles ?? [], roleSection);

  return (
    <TooltipProvider>
      <div className="flex h-full min-h-0 flex-col overflow-y-auto">
        <div className="flex w-full flex-col gap-8 px-6 py-5">
          <WorkflowsPageHeader
            onImport={() => setImporting(true)}
            onCreate={() => setCreating(true)}
          />

          <LibraryReadState pending={query.isPending} error={query.error} />

          {library ? (
            <>
              <WorkflowRepositoriesProvider
                available={sharingAvailable}
                entries={library.workflows}
              >
                {/* The focus comes here when the row of a closed dialog is gone, such as after a delete. */}
                <section
                  ref={workflowList}
                  aria-label="Workflow list"
                  tabIndex={-1}
                  className="flex flex-col gap-4 outline-none"
                >
                  {sharingAvailable && filter.workspaces.length > 0 ? (
                    <div className="flex items-center gap-2">
                      <WorkspacePicker
                        workspaces={filter.workspaces}
                        value={workspaceFilter}
                        allowAll
                        onValueChange={filter.setWorkspaceId}
                        label="Workspace"
                        variant="chip"
                      />
                    </div>
                  ) : null}
                  <RepositoryWorkflowsNotices workspaceId={workspaceFilter} />
                  <WorkflowList
                    entries={library.workflows}
                    workspaceId={workspaceFilter}
                    defaultWorkflowId={library.defaultWorkflowId}
                    duplicatingId={duplicatingId}
                    commands={{
                      openDialog: rowDialog.show,
                      duplicate: (entry) => duplicate(entry.id),
                      setDefault: (entry) =>
                        setDefault.mutate(
                          { workflowId: entry.id },
                          {
                            onError: (cause) =>
                              toast.error("The default workflow could not change", {
                                description: errorMessage(cause),
                              }),
                          },
                        ),
                    }}
                  />
                  {workspaceFilter === null ? (
                    <EmptyWorkflowsCard
                      workflows={library.workflows}
                      onCreate={() => setCreating(true)}
                    />
                  ) : null}
                </section>
              </WorkflowRepositoriesProvider>
              <WorkflowRolesSection
                ref={roleSection}
                library={library}
                commands={roleDialogs.commands}
              />
            </>
          ) : null}
        </div>

        {newMounted ? (
          <NewWorkflowDialog
            open={creating}
            workflows={library?.workflows ?? []}
            onOpenChange={setCreating}
            onCreated={(workflowId) => navigate(workflowPath(workflowId))}
          />
        ) : null}
        {importMounted ? (
          <ImportWorkflowDialog
            open={importing}
            onOpenChange={setImporting}
            onImported={(workflowId) => navigate(workflowPath(workflowId))}
          />
        ) : null}
        <WorkflowRowDialogs
          dialog={rowDialog.current}
          defaultWorkflowId={library?.defaultWorkflowId}
          onOpenTask={openTask}
        />
        {roleDialogs.dialogs}
      </div>
    </TooltipProvider>
  );
}
