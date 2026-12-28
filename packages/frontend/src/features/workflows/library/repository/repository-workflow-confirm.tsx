import type { WorkspaceRecord } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useRemoveWorkflowFromRepository } from "@openducktor/frontend-core/queries/shared-repo-files";
import { Replace, Trash2 } from "lucide-react";
import type { ReactElement } from "react";
import { ConfirmDialog, ConfirmSubject } from "@/components/features/confirm/confirm-dialog";
import { confirmationOf, type RepositoryChange } from "./repository-changes";
import { type RemovableWorkflowFile, scopeOf } from "./workflow-repository-model";

/** A removal of a workflow file from the repository of a workspace. */
export type RepositoryWorkflowRemoval = {
  readonly workspace: WorkspaceRecord;
  readonly name: string;
  readonly file: RemovableWorkflowFile;
  /** The library keeps its workflow. A file of a teammate has none. */
  readonly inLibrary: boolean;
};

/** Confirms the removal of a workflow file from the repository of a workspace. */
export function RepositoryWorkflowRemoveConfirm({
  request,
  open,
  onClose,
}: {
  /** The last removal, which the dialog keeps while it closes. */
  request: RepositoryWorkflowRemoval | null;
  open: boolean;
  onClose: () => void;
}): ReactElement {
  const remove = useRemoveWorkflowFromRepository();
  const close = () => {
    remove.reset();
    onClose();
  };
  return (
    <ConfirmDialog
      open={open && request !== null}
      onOpenChange={(next) => !next && close()}
      title="Remove from repository"
      description={
        request
          ? `Delete the workflow file from the repository of ${request.workspace.workspaceName}.`
          : ""
      }
      icon={Trash2}
      subject={request ? <ConfirmSubject name={request.name} id={request.file.path} /> : null}
      impact={
        request
          ? {
              changes: ["Delete the file"],
              kept: request.inLibrary ? ["The workflow in your library"] : undefined,
              warning: "Commit and push the change to share it.",
            }
          : null
      }
      confirmLabel="Remove"
      variant="destructive"
      pending={remove.isPending}
      error={remove.error ? errorMessage(remove.error) : null}
      onConfirm={() => {
        if (request)
          remove.mutate(
            {
              scope: scopeOf(request.workspace),
              path: request.file.path,
              expectedRevision: request.file.revision,
            },
            { onSuccess: close },
          );
      }}
    />
  );
}

const repositoriesText = (count: number) =>
  `${count} ${count === 1 ? "repository" : "repositories"}`;

const namesText = (names: readonly string[]) =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * Confirms the changes of Save in repositories when they remove the file from a repository or
 * replace a file that matches no published version. It lists each repository that loses the file
 * or its changes. The saves and updates of the same Apply run with them.
 */
export function RepositoryChangesConfirm({
  open,
  workflowName,
  version,
  path,
  changes,
  onOpenChange,
  onConfirm,
  onCloseAutoFocus,
}: {
  open: boolean;
  workflowName: string;
  /** The latest published version, which a save writes. */
  version: number;
  /** The path of the file in each repository. */
  path: string;
  changes: readonly RepositoryChange[];
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  onCloseAutoFocus: (event: Event) => void;
}): ReactElement {
  const { removedFrom, replacedIn, lostIn, saveCount, updateCount } = confirmationOf(changes);
  const removes = removedFrom.length > 0;
  const several = removedFrom.length > 1;
  let title = "Replace the repository changes";
  if (removes) title = several ? "Remove from repositories" : "Remove from repository";
  const description = removes
    ? `Remove ${workflowName} from ${several ? repositoriesText(removedFrom.length) : removedFrom[0]}?`
    : `Replace the changed file in ${namesText(replacedIn)} with version ${version} of ${workflowName}?`;
  const otherWrites = saveCount + updateCount + (removes ? replacedIn.length : 0);
  let confirmLabel = removes ? "Remove" : "Replace";
  if (otherWrites > 0) confirmLabel = "Apply";
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      icon={removes ? Trash2 : Replace}
      subject={<ConfirmSubject name={workflowName} id={path} />}
      impact={{
        changes: [
          ...removedFrom.map((name) => `Delete the file from ${name}`),
          ...replacedIn.map((name) => `Replace the file in ${name} with version ${version}`),
          ...(saveCount > 0 ? [`Save version ${version} in ${repositoriesText(saveCount)}`] : []),
          ...(updateCount > 0
            ? [`Update the file to version ${version} in ${repositoriesText(updateCount)}`]
            : []),
        ],
        kept: ["The workflow in your library"],
        warning:
          lostIn.length > 0
            ? `The repository changes in ${namesText(lostIn)} will be lost. Commit and push the changes to share them.`
            : "Commit and push the changes to share them.",
      }}
      confirmLabel={confirmLabel}
      variant="destructive"
      pending={false}
      error={null}
      onConfirm={onConfirm}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  );
}
