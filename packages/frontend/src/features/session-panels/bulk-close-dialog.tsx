import { X } from "lucide-react";
import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { BulkCloseDialogModel } from "./use-session-panel-bulk-close";

const plural = (count: number, one: string, many: string): string =>
  `${count} ${count === 1 ? one : many}`;

/** The text of the question, such as `2 files have unsaved changes and 1 terminal runs a command.` */
const bulkCloseDescription = ({
  files,
  terminals,
}: {
  files: number;
  terminals: number;
}): string => {
  const facts = [
    files > 0 ? plural(files, "file has unsaved changes", "files have unsaved changes") : null,
    terminals > 0 ? plural(terminals, "terminal runs a command", "terminals run a command") : null,
  ].filter((fact) => fact !== null);
  const results = [
    files > 0 ? "discards the edits" : null,
    terminals > 0 ? "stops the commands" : null,
  ].filter((result) => result !== null);
  return `${facts.join(" and ")}. Closing ${results.join(" and ")}.`;
};

/** Asks once before a bulk close drops unsaved edits or stops running commands. */
export function BulkCloseDialog({
  model,
  onConfirm,
}: {
  model: BulkCloseDialogModel;
  onConfirm: () => void;
}): ReactElement {
  const { candidate } = model;
  return (
    <Dialog open={candidate !== null} onOpenChange={(open) => !open && model.onCancel()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Close tabs?</DialogTitle>
          <DialogDescription>
            {candidate ? bulkCloseDescription(candidate) : null}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="border-t border-border pt-5">
          <Button type="button" variant="outline" onClick={model.onCancel}>
            Cancel
          </Button>
          <Button type="button" variant="destructive" onClick={onConfirm}>
            <X data-icon="inline-start" />
            Close tabs
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
