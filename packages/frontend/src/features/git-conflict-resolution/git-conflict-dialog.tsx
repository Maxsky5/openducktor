import { memo, type ReactElement, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  DIALOG_PADDED_BODY_CLASS_NAME,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { GitConflict } from "@openducktor/frontend-core/git/contracts";
import {
  getGitConflictCopy,
  getGitConflictTitle,
} from "@openducktor/frontend-core/git/conflicts/conflict-copy";
import { INLINE_CODE_CLASS_NAME } from "@/components/ui/inline-code-text";
import { GIT_CONFLICT_TEST_IDS } from "./constants";
import { GitConflictActions } from "./git-conflict-actions";
import type { GitConflictActionsModel } from "@openducktor/frontend-core/git/conflicts/git-conflict-actions-model";

type GitConflictDialogProps = {
  conflict: GitConflict | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actions: GitConflictActionsModel;
  testId?: string;
  abortTestId?: string;
  askBuilderTestId?: string;
};

export const GitConflictDialog = memo(function GitConflictDialog({
  conflict,
  open,
  onOpenChange,
  actions,
  testId = GIT_CONFLICT_TEST_IDS.dialog,
  abortTestId = GIT_CONFLICT_TEST_IDS.abortButton,
  askBuilderTestId = GIT_CONFLICT_TEST_IDS.askBuilderButton,
}: GitConflictDialogProps): ReactElement {
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && actions.isDisabled) {
          return;
        }
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="max-w-xl" data-testid={testId}>
        <DialogHeader>
          <DialogTitle>
            {conflict ? getGitConflictTitle(conflict) : "Git conflict detected"}
          </DialogTitle>
          <DialogDescription>
            {conflict ? toConflictDescription(conflict, actions.help?.recipientLabel) : null}
          </DialogDescription>
        </DialogHeader>

        <DialogBody className={cn(DIALOG_PADDED_BODY_CLASS_NAME, "pt-4")}>
          {conflict ? (
            <div className="space-y-4">
              <div>
                <p className="text-sm font-medium text-foreground">Conflicted files</p>
                <ul className="mt-2 max-h-40 list-disc space-y-1 overflow-auto pl-5 text-sm text-muted-foreground">
                  {conflict.conflictedFiles.map((file) => (
                    <li key={file}>{file}</li>
                  ))}
                  {conflict.conflictedFiles.length === 0 ? <li>Unavailable</li> : null}
                </ul>
              </div>

              <div>
                <p className="text-sm font-medium text-foreground">Git output</p>
                <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap text-foreground">
                  {conflict.output || "Unavailable"}
                </pre>
              </div>
            </div>
          ) : null}
        </DialogBody>

        <DialogFooter className="mt-0 w-full items-stretch border-t border-border pt-5 sm:flex-wrap sm:items-center">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={actions.isDisabled}
          >
            Close
          </Button>

          <GitConflictActions
            actions={actions}
            abortTestId={abortTestId}
            askBuilderTestId={askBuilderTestId}
            size="default"
            containerClassName="w-full items-stretch sm:w-auto sm:items-end"
            className="flex w-full flex-col-reverse gap-2 [&>button]:w-full sm:w-auto sm:flex-row sm:flex-wrap sm:items-center sm:[&>button]:w-auto"
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
});

const toConflictDescription = (conflict: GitConflict, recipient: string | undefined): ReactNode => {
  const { operationLabel } = getGitConflictCopy(conflict.operation);
  if (!conflict.operation)
    return "Git could not identify the operation. Resolve the conflicting files in your repository before continuing.";

  return (
    <>
      The {operationLabel}
      {conflict.targetBranch ? (
        <>
          {" "}
          onto <code className={INLINE_CODE_CLASS_NAME}>{conflict.targetBranch}</code>
        </>
      ) : null}{" "}
      stopped on conflicts.
      {" Abort the git operation"}
      {recipient ? ` or send the conflict to ${recipient} for resolution.` : "."}
    </>
  );
};
