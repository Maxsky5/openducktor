import { useBoardWorkspaces } from "@/state/use-board-workspaces";
import { Star } from "lucide-react";
import type { ReactElement } from "react";
import { ConfirmDialog, ConfirmSubject } from "@/components/features/confirm/confirm-dialog";
import { commandStatus, useMakeDefaultForAll } from "../use-workflow-library-commands";
import type { RowDialogProps } from "./use-row-dialog";
import { availabilitySummary } from "./workflow-availability";

/**
 * Makes a workflow that some repositories cannot use the default. The default must be available
 * to all repositories, so the command does that first and then sets the default.
 */
export function MakeDefaultDialog({
  entry,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: RowDialogProps): ReactElement {
  const workspaces = useBoardWorkspaces();
  const makeDefault = useMakeDefaultForAll();
  const { pending, error } = commandStatus(makeDefault);
  const close = () => {
    makeDefault.reset();
    onOpenChange(false);
  };
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title="Make it the default"
      description="New tasks use the default workflow unless you pick another one. Every repository can use the default."
      icon={Star}
      subject={<ConfirmSubject name={entry.name} id={entry.id} />}
      impact={{
        changes: [
          `Make it available to all repositories. Now: ${availabilitySummary(entry.availability, workspaces)}`,
          "Make it the default workflow",
        ],
        warning: "To limit it again, make another workflow the default first.",
      }}
      confirmLabel="Make it the default"
      variant="default"
      pending={pending}
      error={error}
      onCloseAutoFocus={onCloseAutoFocus}
      onConfirm={() => makeDefault.mutate({ workflowId: entry.id }, { onSuccess: close })}
    />
  );
}
