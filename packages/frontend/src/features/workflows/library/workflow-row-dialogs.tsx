import type { ReactElement } from "react";
import { AvailabilityDialog } from "./availability-dialog";
import { DeleteWorkflowDialog } from "./delete-workflow-dialog";
import { ExportWorkflowDialog } from "./export-workflow-dialog";
import { MakeDefaultDialog } from "./make-default-dialog";
import { PublishDraftDialog } from "./publish-draft-dialog";
import type { RowDialogKind, RowDialogProps } from "./use-row-dialog";

/**
 * The dialog that a row of the workflow list opened: Publish, Availability, Make default, Export,
 * or Delete.
 */
export function WorkflowRowDialogs({
  dialog,
  defaultWorkflowId,
  onOpenTask,
}: {
  dialog: { kind: RowDialogKind; props: RowDialogProps } | null;
  /** The workflow of a new task. */
  defaultWorkflowId: string | undefined;
  /** Opens the details of a task that stops a delete. */
  onOpenTask: (workspaceId: string, taskId: string) => void;
}): ReactElement | null {
  if (!dialog) return null;
  const { props } = dialog;
  const isDefault = props.entry.id === defaultWorkflowId;
  switch (dialog.kind) {
    case "publish":
      return <PublishDraftDialog {...props} />;
    case "availability":
      return <AvailabilityDialog {...props} isDefault={isDefault} />;
    case "default":
      return <MakeDefaultDialog {...props} />;
    case "export":
      return (
        <ExportWorkflowDialog
          open={props.open}
          onOpenChange={props.onOpenChange}
          onCloseAutoFocus={props.onCloseAutoFocus}
          workflowId={props.entry.id}
          workflowName={props.entry.name}
          latestVersion={props.entry.latestVersion}
          hasDraft={props.entry.draft !== null}
        />
      );
    case "delete":
      return <DeleteWorkflowDialog {...props} isDefault={isDefault} onOpenTask={onOpenTask} />;
  }
}
