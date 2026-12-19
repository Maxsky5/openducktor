import type { AgentChatRef } from "@openducktor/contracts";
import { SESSION_SNOOZE_LABELS } from "@openducktor/frontend-core/sessions/navigation/session-snooze";
import { useCustomSnoozeForm } from "@openducktor/frontend-core/sessions/navigation/use-custom-snooze-form";
import { AlarmClock, LoaderCircle } from "lucide-react";
import { type FormEvent, type ReactElement, useId } from "react";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * The Custom snooze of a session: a date and a time on the device clock. One line under the
 * fields states when the session wakes. A time in the past or a host failure keeps the dialog open
 * with the values, and the line shows the reason in its place.
 */
export function SessionSnoozeDialog({
  open,
  chat,
  title,
  onClose,
  onCloseAutoFocus,
}: {
  open: boolean;
  chat: AgentChatRef;
  title: string;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}): ReactElement {
  const form = useCustomSnoozeForm(chat);
  const { error } = form;
  const isPending = form.pending;
  const fieldId = useId();
  const statusId = `${fieldId}-status`;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await form.submit()) onClose();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !isPending) onClose();
      }}
    >
      <DialogContent
        className="p-0 sm:max-w-md"
        // The fixed status line keeps the height, so the dialog needs no resize and no scrollbar gutter.
        resize={false}
        onCloseAutoFocus={onCloseAutoFocus}
        closeButton={isPending ? null : undefined}
      >
        <form className="flex min-h-0 flex-col" noValidate onSubmit={(event) => void submit(event)}>
          <DialogHeader className="border-b border-border px-5 py-4 pr-12">
            <DialogTitle>{SESSION_SNOOZE_LABELS.customTitle}</DialogTitle>
            <DialogDescription className="truncate" title={title}>
              {title}
            </DialogDescription>
          </DialogHeader>
          <fieldset disabled={isPending} className="flex min-h-0 flex-1 flex-col border-0 p-0">
            <DialogBody className="flex flex-col gap-3 px-5 py-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${fieldId}-date`}>Date</Label>
                  <Input
                    id={`${fieldId}-date`}
                    type="date"
                    min={form.minDate}
                    value={form.fields.date}
                    onChange={(event) => {
                      const date = event.target.value;
                      form.update((fields) => ({ ...fields, date }));
                    }}
                    aria-invalid={error !== null}
                    aria-describedby={statusId}
                    className="aria-invalid:border-destructive-border"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${fieldId}-time`}>Time</Label>
                  <Input
                    id={`${fieldId}-time`}
                    type="time"
                    value={form.fields.time}
                    onChange={(event) => {
                      const time = event.target.value;
                      form.update((fields) => ({ ...fields, time }));
                    }}
                    aria-invalid={error !== null}
                    aria-describedby={statusId}
                    className="aria-invalid:border-destructive-border"
                  />
                </div>
              </div>
              {/* One line in a fixed slot, so the dialog keeps its height when an error shows. */}
              <p
                id={statusId}
                role={error ? "alert" : undefined}
                className={cn(
                  "min-h-5 text-sm",
                  error ? "text-destructive" : "text-muted-foreground",
                )}
              >
                {form.status}
              </p>
            </DialogBody>
            <DialogFooter className="mt-0 border-t border-border px-5 py-4">
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit">
                {isPending ? (
                  <LoaderCircle
                    className="animate-spin"
                    data-icon="inline-start"
                    aria-hidden="true"
                  />
                ) : (
                  <AlarmClock data-icon="inline-start" aria-hidden="true" />
                )}
                {SESSION_SNOOZE_LABELS.customSubmit}
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}
