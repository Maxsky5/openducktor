import { LoaderCircle, Save } from "lucide-react";
import type { ReactElement, Ref } from "react";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import {
  resolveSettingsModalFooter,
  type SettingsModalFooterState,
} from "./settings-modal-footer-state";

type SettingsModalFooterProps = SettingsModalFooterState & {
  saveButtonRef?: Ref<HTMLButtonElement>;
  onCancel: () => void;
  onSave: () => void;
};

export function SettingsModalFooter({
  saveButtonRef,
  saveState,
  validationSummary,
  errors,
  location,
  onCancel,
  onSave,
}: SettingsModalFooterProps): ReactElement | null {
  // These sections save each change at once. A draft of another section keeps the footer.
  if (["runners", "models"].includes(location.section) && !saveState.hasUnsavedChanges) return null;
  if (location.section === "remote-access") {
    return (
      <DialogFooter className="mt-0 flex-row items-center justify-start gap-4 border-t border-border px-6 py-4">
        <Button type="button" variant="outline" disabled={saveState.isSaving} onClick={onCancel}>
          Cancel
        </Button>
        <p className="text-xs text-muted-foreground">Remote control changes save immediately.</p>
      </DialogFooter>
    );
  }
  const { isSaveDisabled, messages } = resolveSettingsModalFooter({
    saveState,
    validationSummary,
    errors,
    location,
  });

  return (
    <DialogFooter className="mt-0 flex-row flex-wrap items-center gap-2 border-t border-border px-4 py-3 sm:flex-nowrap sm:gap-3 sm:px-6 sm:py-4">
      <Button type="button" variant="outline" disabled={saveState.isSaving} onClick={onCancel}>
        Cancel
      </Button>

      <div className="-order-1 flex min-w-0 grow basis-full flex-col gap-1 text-sm empty:hidden sm:order-none sm:basis-0 sm:flex-row">
        {messages.map((message) => (
          <span key={message.id} className="whitespace-pre-wrap break-words text-destructive-muted">
            {message.text}
          </span>
        ))}
      </div>

      <Button ref={saveButtonRef} type="button" disabled={isSaveDisabled} onClick={onSave}>
        {saveState.isSaving ? (
          <LoaderCircle className="animate-spin" data-icon="inline-start" />
        ) : (
          <Save data-icon="inline-start" />
        )}
        {saveState.isSaving ? "Saving…" : "Save settings"}
      </Button>
    </DialogFooter>
  );
}
