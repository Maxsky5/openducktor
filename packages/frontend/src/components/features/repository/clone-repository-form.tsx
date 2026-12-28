import type { RunnerSummary } from "@openducktor/contracts";
import { useRunnerName } from "@openducktor/frontend-core/queries/runners";
import { CloneRepositoryPicker, RepositoryAddress } from "./clone-repository-picker";
import { FolderOpen, GitFork } from "lucide-react";
import { type ReactElement, useId, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useDialogPresence } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { FolderPickerDialog } from "./folder-picker-dialog";
import { type CloneRepositoryController } from "./use-clone-repository";

export function CloneRepositoryFields({
  runner,
  controller,
}: {
  runner: RunnerSummary;
  controller: CloneRepositoryController;
}): ReactElement {
  const runnerName = useRunnerName(runner);
  const id = useId();
  const [browse, setBrowse] = useState(false);
  const pickerMounted = useDialogPresence(browse);
  const { isConfigured, request, locked } = controller;
  const destination = (
    <div className="grid min-w-0 gap-2">
      <div className="grid min-w-0 gap-2">
        <Label htmlFor={`${id}-path`}>New destination folder</Label>
        <div className="flex items-center gap-2">
          <Input
            id={`${id}-path`}
            className="min-w-0 flex-1 font-mono"
            value={controller.destination}
            title={request?.path}
            onChange={(event) => controller.setDestination(event.currentTarget.value)}
            spellCheck={false}
            placeholder="Full path to a new folder"
          />
          <Button
            type="button"
            variant="outline"
            aria-label="Browse parent folder"
            title="Browse parent folder"
            className="px-2.5 @sm/clone:px-4"
            onClick={() => setBrowse(true)}
          >
            <FolderOpen aria-hidden /> <span className="hidden @sm/clone:inline">Browse</span>
          </Button>
        </div>
      </div>
      {runnerName && (
        <p className="text-xs text-muted-foreground wrap-anywhere">
          Git uses the credentials on {runnerName}.
        </p>
      )}
      {controller.error ? (
        <Alert variant="destructive" className="wrap-anywhere">
          {controller.error}
        </Alert>
      ) : null}
    </div>
  );
  return (
    <>
      <fieldset className="@container/clone grid min-w-0 gap-4" disabled={locked}>
        {isConfigured ? (
          <>
            <div className="grid gap-2">
              <span className="text-sm font-medium">Repository</span>
              {controller.url ? (
                <RepositoryAddress controller={controller} />
              ) : (
                <p className="text-sm text-muted-foreground">
                  OpenDucktor does not know an HTTPS or SSH address of this repository. Clone it
                  yourself, then choose Existing folder.
                </p>
              )}
            </div>
            {destination}
          </>
        ) : (
          <CloneRepositoryPicker controller={controller}>{destination}</CloneRepositoryPicker>
        )}
      </fieldset>
      {pickerMounted ? (
        <FolderPickerDialog
          open={browse}
          onOpenChange={setBrowse}
          title="Choose parent folder"
          runnerId={runner.runnerId}
          description="Git creates the new folder in this one."
          confirmLabel="Use this folder"
          onConfirm={controller.chooseParent}
        />
      ) : null}
    </>
  );
}

/** The button keeps its label and its width while the clone runs, so the footer does not move. */
export function CloneRepositoryAction({
  controller,
}: {
  controller: CloneRepositoryController;
}): ReactElement {
  const { pending, request, locked, submit } = controller;
  return (
    <Button
      type="button"
      className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      // A disabled button loses the focus, and Tab then leaves the dialog. A running clone keeps it.
      disabled={!request || (locked && !pending)}
      aria-disabled={pending}
      aria-busy={pending}
      onClick={() => void submit()}
    >
      {pending ? <Spinner className="size-4" /> : <GitFork aria-hidden />}
      Clone
    </Button>
  );
}
