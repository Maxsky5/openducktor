import { RunnerStatus } from "@/components/features/runners/runner-picker";
import type { RuntimeProfileSavedSessionImpact, RunnerSummary } from "@openducktor/contracts";
import { AlertTriangle, Save, Trash2, X } from "lucide-react";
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
import type { RuntimeProfileAffectedDefault } from "./settings-runtime-profiles-model";

export type RuntimeProfileConfirmEntry = {
  impact: RuntimeProfileSavedSessionImpact;
  affectedDefaults: RuntimeProfileAffectedDefault[];
  liveSessionCount: number;
};

type RuntimeProfileConfirmDialogProps = {
  onCloseAutoFocus: (event: Event) => void;
  runner: RunnerSummary | undefined;
  open: boolean;
  entries: readonly RuntimeProfileConfirmEntry[];
  onConfirm: () => void;
  onCancel: () => void;
};

const confirmDialogTitle = (removalCount: number, loginFolderChangeCount: number): string => {
  if (removalCount > 0 && loginFolderChangeCount > 0) {
    return "Confirm runtime profile changes";
  }
  if (removalCount > 0) {
    return "Remove runtime profile";
  }
  return "Change login folder";
};

export function RuntimeProfileConfirmDialog({
  onCloseAutoFocus,
  runner,
  open,
  entries,
  onConfirm,
  onCancel,
}: RuntimeProfileConfirmDialogProps): ReactElement {
  const removals = entries.filter((entry) => entry.impact.reason === "remove");
  const loginFolderChanges = entries.filter(
    (entry) => entry.impact.reason === "login_folder_changed",
  );
  const title = confirmDialogTitle(removals.length, loginFolderChanges.length);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onCancel();
      }}
    >
      <DialogContent
        closeButton={null}
        className="max-w-lg overflow-hidden p-0"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="border-b border-border px-6 py-5">
          <DialogTitle className="text-lg">{title}</DialogTitle>
          <DialogDescription>
            Review how these runtime profile changes affect saved sessions and workspace defaults.
          </DialogDescription>
          {runner ? <RunnerStatus runner={runner} /> : null}
        </DialogHeader>
        <DialogBody className="space-y-4 overflow-y-auto px-6 py-5">
          {removals.map(({ impact, affectedDefaults, liveSessionCount }) => (
            <section
              key={`remove:${impact.runtimeProfileId}`}
              className="space-y-2.5 rounded-lg border border-warning-border bg-warning-surface p-3.5 text-sm text-warning-surface-foreground"
            >
              <div className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
                <p>Remove "{impact.profileName}"</p>
              </div>
              <div className="space-y-1.5 text-xs leading-relaxed">
                <p>
                  Saved sessions ({impact.savedSessionCount}) stay in the lists with a Removed mark
                  and cannot open again in OpenDucktor.
                </p>
                {liveSessionCount > 0 ? (
                  <p>
                    Live sessions that will stop: {liveSessionCount}. You will also review them
                    before the save applies.
                  </p>
                ) : null}
                <p className="opacity-85">
                  Saved secret variables for this profile are deleted. The login folder and native
                  history are not deleted.
                </p>
              </div>
              {affectedDefaults.length > 0 ? (
                <div className="border-t border-warning-border/60 pt-2.5 text-xs">
                  <p className="font-medium">Defaults using this profile:</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {affectedDefaults.map((item) => (
                      <li key={`${item.workspaceId}:${item.scope}`}>
                        {item.workspaceName}: {item.scope}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>
          ))}

          {loginFolderChanges.map(({ impact }) => (
            <section
              key={`login:${impact.runtimeProfileId}`}
              className="space-y-1.5 rounded-lg border border-warning-border bg-warning-surface p-3.5 text-sm text-warning-surface-foreground"
            >
              <div className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
                <p>Login folder changed for "{impact.profileName}"</p>
              </div>
              <p className="text-xs leading-relaxed">
                This profile has {impact.savedSessionCount} saved{" "}
                {impact.savedSessionCount === 1 ? "session" : "sessions"}. Existing sessions can
                fail to open because their history is in the earlier folder.
              </p>
            </section>
          ))}
        </DialogBody>
        <DialogFooter className="mt-0 gap-3 border-t border-border px-6 py-4">
          <Button type="button" variant="outline" onClick={onCancel}>
            <X /> Cancel
          </Button>
          <Button
            type="button"
            variant={removals.length > 0 ? "destructive" : "default"}
            onClick={onConfirm}
          >
            {removals.length > 0 ? (
              <>
                <Trash2 data-icon="inline-start" />
                {removals.length > 1 ? "Remove profiles" : "Remove profile"}
              </>
            ) : (
              <>
                <Save data-icon="inline-start" />
                Save changes
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
