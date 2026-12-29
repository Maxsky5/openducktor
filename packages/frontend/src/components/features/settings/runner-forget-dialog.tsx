import type { DisplayRunner } from "@openducktor/core";
import {
  type RunnerManagement,
  runnerForgetPreviewQueryOptions,
  runnerForgetWarning,
} from "@openducktor/frontend-core/queries/runner-management";
import { useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Dialog } from "@/components/ui/dialog";
import { SettingsDialogForm } from "./settings-dialog-form";

/** Counts the affected records before the user can confirm. The count keeps one line. */
export function RunnerForgetDialog({
  runner: { runnerId, displayName },
  change,
  open,
  onCloseAutoFocus,
  close,
}: {
  runner: DisplayRunner;
  change: RunnerManagement["change"];
  open: boolean;
  onCloseAutoFocus: (event: Event) => void;
  close: () => void;
}) {
  const preview = useQuery({ ...runnerForgetPreviewQueryOptions(runnerId), enabled: open });
  let affected = "Counting the affected work…";
  if (preview.data) affected = runnerForgetWarning.affected(preview.data);
  else if (preview.error) affected = "Could not count the affected work.";
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !change.isPending) close();
      }}
    >
      <SettingsDialogForm
        onCloseAutoFocus={onCloseAutoFocus}
        title={`Forget ${displayName}?`}
        submitLabel="Forget runner"
        destructiveIcon={Trash2}
        pending={change.isPending}
        canSubmit={preview.isSuccess && !preview.isFetching}
        error={(change.error ?? preview.error)?.message}
        onSubmit={() => change.mutate({ kind: "forget", runnerId }, { onSuccess: close })}
      >
        <Alert variant="destructive" role="note">
          <AlertDescription className="grid gap-2">
            <p className="font-medium">{affected}</p>
            <p>{runnerForgetWarning.consequence}</p>
          </AlertDescription>
        </Alert>
      </SettingsDialogForm>
    </Dialog>
  );
}
