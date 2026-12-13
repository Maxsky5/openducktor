import { WORKSPACE_SESSION_MANUAL_TITLE_LIMIT } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  canSaveSessionRename,
  RENAME_CHAT_TEXT,
} from "@openducktor/frontend-core/workspace-sessions/workspace-session-rename";
import { LoaderCircle, Save } from "lucide-react";
import { type ReactElement, useId, useState } from "react";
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

type Props = {
  kind: "workspace" | "side_chat";
  open: boolean;
  initialTitle: string;
  isPending: boolean;
  error: Error | null;
  onSave: (name: string) => void;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
};

export function SessionRenameDialog({
  kind,
  open,
  initialTitle,
  isPending,
  error,
  onSave,
  onClose,
  onCloseAutoFocus,
}: Props): ReactElement {
  const nameId = useId();
  const [draft, setDraft] = useState(initialTitle);
  const sideChat = kind === "side_chat";
  const canSave = canSaveSessionRename({ kind, initialTitle, draft, isPending });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !isPending) onClose();
      }}
    >
      <DialogContent
        className="p-0 sm:max-w-md"
        onCloseAutoFocus={onCloseAutoFocus}
        closeButton={isPending ? null : undefined}
      >
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSave) onSave(draft.trim());
          }}
        >
          <DialogHeader className="border-b border-border px-5 py-4 pr-12">
            <DialogTitle>{sideChat ? "Rename side chat" : RENAME_CHAT_TEXT.title}</DialogTitle>
            <DialogDescription>
              {sideChat
                ? "This name appears in the tab and in session references."
                : RENAME_CHAT_TEXT.description}
            </DialogDescription>
          </DialogHeader>
          <fieldset disabled={isPending} className="flex min-h-0 flex-1 flex-col border-0 p-0">
            <DialogBody className="flex flex-col gap-1.5 px-5 py-4">
              <Label htmlFor={nameId}>{RENAME_CHAT_TEXT.nameLabel}</Label>
              <Input
                id={nameId}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                maxLength={WORKSPACE_SESSION_MANUAL_TITLE_LIMIT}
                required={sideChat}
                autoComplete="off"
              />
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {errorMessage(error)}
                </p>
              )}
            </DialogBody>
            <DialogFooter className="mt-0 border-t border-border px-5 py-4">
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={!canSave}>
                {isPending ? (
                  <LoaderCircle
                    className="animate-spin"
                    data-icon="inline-start"
                    aria-hidden="true"
                  />
                ) : (
                  <Save data-icon="inline-start" aria-hidden="true" />
                )}
                {isPending ? RENAME_CHAT_TEXT.saving : RENAME_CHAT_TEXT.save}
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}
