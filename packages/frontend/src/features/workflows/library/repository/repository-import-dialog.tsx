import type { WorkflowImportPreview, WorkspaceRecord } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { workflowImportPreviewQueryOptions } from "@openducktor/frontend-core/queries/workflow-library";
import { useQuery } from "@tanstack/react-query";
import { FileDown, FileUp, Loader2 } from "lucide-react";
import { type ReactElement, useState } from "react";
import { useNavigate } from "react-router";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useImportWorkflow } from "../../use-workflow-library-commands";
import { WORKFLOW_DIALOG } from "../../workflow-dialog";
import { workflowPath } from "../../workflow-routes";
import { invalidLocation } from "../import-location";
import {
  conflictChoices,
  type ReadyPreview,
  type RoleChoice,
  type Target,
} from "../import-choices";
import { ImportSummary } from "../import-summary";

/**
 * An import of a repository file. `use` makes the file the draft of its library workflow, the way
 * back from a changed file. `add` imports a file without a library workflow, such as the workflow
 * of a teammate.
 */
export type RepositoryImport = {
  readonly workspace: WorkspaceRecord;
  readonly file: { readonly path: string; readonly text: string; readonly revision: string };
  readonly name: string;
} & (
  | { readonly mode: "use"; readonly workflowId: string }
  | { readonly mode: "add"; readonly workflowId?: undefined }
);

const COPY = {
  use: { title: "Import the repository file", action: "Import", Icon: FileDown },
  add: { title: "Add to library", action: "Add to library", Icon: FileUp },
} as const;

const descriptionOf = ({ mode, name, workspace }: RepositoryImport): string =>
  mode === "use"
    ? `The file in ${workspace.workspaceName} becomes the draft of your workflow ${name}. The editor opens on the draft: review it, then publish it.`
    : `Import the file of ${workspace.workspaceName} as a workflow of your library. The import saves a draft and opens it.`;

/** Why the file cannot be imported, with an optional title. */
type ImportProblem = { readonly title?: string; readonly message: string };

/**
 * Why the import cannot run: the preview read failed, the file is not a workflow file, or, for
 * `use`, the file names another workflow. Null when the import can run.
 */
const problemOf = (
  request: RepositoryImport,
  result: WorkflowImportPreview | undefined,
  error: Error | null,
): ImportProblem | null => {
  if (error) return { message: errorMessage(error) };
  if (result?.outcome === "invalid")
    return {
      title: "The file cannot be imported",
      message: `${result.message}${invalidLocation(result)}`,
    };
  if (
    result?.outcome === "ready" &&
    request.mode === "use" &&
    (result.match !== "custom" || result.workflowId !== request.workflowId)
  )
    return {
      message: `The file has workflow ID "${result.workflowId}", not "${request.workflowId}". Correct the ID in the file, or replace the file with a library version.`,
    };
  return null;
};

/**
 * `use` updates the library workflow. `add` updates a custom workflow of the same ID, as the
 * import does, and the user can pick a new workflow instead.
 */
const defaultTargetOf = (request: RepositoryImport, ready: ReadyPreview | null): Target =>
  request.mode === "use" || ready?.match === "custom" ? "update" : "new";

function ProblemAlert({ problem }: { problem: ImportProblem }): ReactElement {
  return (
    <Alert variant="destructive">
      <div>
        {problem.title ? <AlertTitle>{problem.title}</AlertTitle> : null}
        <AlertDescription>{problem.message}</AlertDescription>
      </div>
    </Alert>
  );
}

/**
 * Imports a workflow file of a repository with the import of the library, then opens the draft in
 * the editor. The import never publishes. A draft that the import replaces needs a confirmation.
 */
export function RepositoryImportDialog({
  request,
  open,
  onClose,
}: {
  request: RepositoryImport;
  open: boolean;
  onClose: () => void;
}): ReactElement {
  const navigate = useNavigate();
  const preview = useQuery({ ...workflowImportPreviewQueryOptions(request.file), enabled: open });
  const importWorkflow = useImportWorkflow();
  const [chosenTarget, setTarget] = useState<Target | null>(null);
  const [roleChoices, setRoleChoices] = useState<Record<string, RoleChoice>>({});
  const [replaceConfirmed, setReplaceConfirmed] = useState(false);
  const problem = problemOf(request, preview.data, preview.error);
  const ready = !problem && preview.data?.outcome === "ready" ? preview.data : null;
  const target = chosenTarget ?? defaultTargetOf(request, ready);
  const confirmed = !(ready?.existingDraft && target === "update") || replaceConfirmed;
  const pending = importWorkflow.isPending;
  const { title, action, Icon } = COPY[request.mode];

  const runImport = () => {
    if (!ready) return;
    importWorkflow.mutate(
      { text: request.file.text, target, roleChoices: conflictChoices(ready, roleChoices) },
      {
        onSuccess: ({ workflowId }) => {
          onClose();
          void navigate(workflowPath(workflowId));
        },
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !pending && onClose()}>
      <DialogContent
        className={WORKFLOW_DIALOG.lg}
        loading={preview.isPending}
        loadingLabel="Reading the file"
      >
        <DialogHeader className={WORKFLOW_DIALOG.header}>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{descriptionOf(request)}</DialogDescription>
        </DialogHeader>
        <DialogBody className={cn(WORKFLOW_DIALOG.body, "flex flex-col gap-4")}>
          <code className="truncate text-xs text-muted-foreground" title={request.file.path}>
            {request.file.path}
          </code>
          {problem ? <ProblemAlert problem={problem} /> : null}
          {ready ? (
            <ImportSummary
              preview={ready}
              target={target}
              onTarget={request.mode === "add" ? setTarget : undefined}
              roleChoices={roleChoices}
              onRoleChoice={(roleId, choice) =>
                setRoleChoices((choices) => ({ ...choices, [roleId]: choice }))
              }
              replaceConfirmed={replaceConfirmed}
              onReplaceConfirmed={setReplaceConfirmed}
              disabled={pending}
            />
          ) : null}
          {importWorkflow.error ? (
            <ProblemAlert problem={{ message: errorMessage(importWorkflow.error) }} />
          ) : null}
        </DialogBody>
        <DialogFooter className={WORKFLOW_DIALOG.footer}>
          <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={!ready || !confirmed || pending} onClick={runImport}>
            {pending ? <Loader2 className="size-4 animate-spin" /> : <Icon className="size-4" />}
            {action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
