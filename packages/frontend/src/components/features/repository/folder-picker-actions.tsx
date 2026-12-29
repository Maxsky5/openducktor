import { Check, type LucideIcon } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import type { FolderPickerController } from "./use-folder-picker-controller";

export function FolderPickerConfirmAction({
  controller,
  confirmLabel,
  icon: Icon = Check,
}: {
  controller: FolderPickerController;
  confirmLabel: string;
  icon?: LucideIcon | undefined;
}): ReactElement {
  return (
    <Button
      type="button"
      // Most folders open at once, so the button keeps its look and shows only the spinner.
      disabled={!controller.isCurrentPathSelectable}
      aria-busy={controller.isSubmitting}
      onClick={() => void controller.confirm()}
    >
      {controller.isSubmitting ? <Spinner className="size-4" /> : <Icon />} {confirmLabel}
    </Button>
  );
}
