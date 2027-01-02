import {
  type ModelEditQuestion,
  modelUsesWarning,
} from "@openducktor/frontend-core/models/model-page-text";
import { CircleMinus, RefreshCw, RotateCcw, X } from "lucide-react";
import type { ReactElement } from "react";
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
import { useSettingsDialogFocus } from "../use-settings-dialog-focus";

type QuestionActions = { onConfirm: () => void; onCancel: () => void; onCheckAgain: () => void };

function TurnOffQuestion({
  question: { title, uses, failures, isReset, action },
  onConfirm,
  onCancel,
  onCheckAgain,
}: QuestionActions & { question: ModelEditQuestion }): ReactElement {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          {uses.length
            ? modelUsesWarning(uses)
            : "Some default models did not load. A default that uses a model that is off does not work."}
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="max-h-60 overflow-y-auto pt-3">
        {uses.length ? (
          <ul className="list-disc space-y-1 pl-5 text-sm wrap-anywhere">
            {uses.map((use) => (
              <li key={use}>{use}</li>
            ))}
          </ul>
        ) : null}
        {failures.length ? (
          <div role="alert" className="mt-2 space-y-1 text-sm wrap-anywhere text-warning-muted">
            <p>Could not check every default model:</p>
            <ul className="list-disc pl-5">
              {failures.map((failure) => (
                <li key={failure}>{failure}</li>
              ))}
            </ul>
            <Button type="button" size="sm" variant="outline" onClick={onCheckAgain}>
              <RefreshCw /> Check again
            </Button>
          </div>
        ) : null}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          <X /> Cancel
        </Button>
        <Button type="button" variant="destructive" onClick={onConfirm}>
          {isReset ? <RotateCcw /> : <CircleMinus />} {action}
        </Button>
      </DialogFooter>
    </>
  );
}

/** Names the defaults that break, and those that did not load, before an edit turns models off. */
export function TurnOffModelsDialog({
  question,
  ...actions
}: QuestionActions & { question: ModelEditQuestion | null }): ReactElement {
  const { trigger, onCloseAutoFocus } = useSettingsDialogFocus();
  return (
    <Dialog
      open={question !== null}
      onOpenChange={(open) => {
        if (!open) actions.onCancel();
      }}
    >
      <DialogContent
        closeButton={null}
        className="max-w-md"
        onOpenAutoFocus={() => {
          // The host opens this dialog with its answer, so the control of the edit has the focus.
          if (document.activeElement instanceof HTMLButtonElement)
            trigger.current = document.activeElement;
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {question ? <TurnOffQuestion question={question} {...actions} /> : null}
      </DialogContent>
    </Dialog>
  );
}
