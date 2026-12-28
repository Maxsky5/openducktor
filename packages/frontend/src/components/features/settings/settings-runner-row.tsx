import { runnerNameSchema } from "@openducktor/contracts";
import type { DisplayRunner } from "@openducktor/core";
import {
  type RunnerManagement,
  runnerReconnectGuide,
  runnerRevocationWarning,
  runnerStartCommand,
} from "@openducktor/frontend-core/queries/runner-management";
import {
  ChevronDown,
  Copy,
  EllipsisVertical,
  FolderGit2,
  KeyRound,
  Pencil,
  Terminal,
  Trash2,
  Unplug,
} from "lucide-react";
import { useId, useState } from "react";
import { useSettingsDialogFocus } from "./use-settings-dialog-focus";
import { useSettingsEditor } from "./use-settings-editor";
import {
  runnerDetails,
  runnerStatusLabel,
} from "@openducktor/frontend-core/connection/runner-selection";
import { RunnerCommand } from "./runner-connection-dialog";
import { SettingsRunnerFavorites } from "./settings-runner-favorites";
import type { RunnerRepositorySettings } from "./settings-runner-repositories";
import { toneBadgeClassName } from "@/lib/task-status-presentation";
import { Badge } from "@/components/ui/badge";
import { focusDialogContent } from "@/lib/focus-dialog-content";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RunnerIcon } from "@/components/features/runners/runner-owner";
import { RunnerAvailability } from "@/components/features/runners/runner-picker";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { SettingsDialogForm } from "./settings-dialog-form";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import type { RunnerNextStep } from "./settings-runners-section";

const connectionBadge = {
  online: toneBadgeClassName("success"),
  offline: toneBadgeClassName("warning"),
  recovering: toneBadgeClassName("info"),
  revoked: toneBadgeClassName("destructive"),
};

type RowProps = {
  runner: DisplayRunner;
  change: RunnerManagement["change"];
  next?: RunnerNextStep | undefined;
  repositories?: RunnerRepositorySettings;
  onRecover: (button: HTMLButtonElement, runnerId: string) => void;
  onForget: (button: HTMLButtonElement, runner: DisplayRunner) => void;
};

function RunnerEditDialog({
  runner,
  change,
  operation,
  open,
  onCloseAutoFocus,
  close,
}: Pick<RowProps, "runner" | "change"> & {
  operation: "rename" | "revoke";
  open: boolean;
  onCloseAutoFocus: (event: Event) => void;
  close: () => void;
}) {
  const [draftName, setName] = useState<string | null>(null);
  const name = draftName ?? runner.registeredName;
  const id = useId();
  const valid = runnerNameSchema.safeParse(name);
  const revoke = operation === "revoke";
  const { runnerId, displayName } = runner;
  const submit = () => {
    if (revoke) change.mutate({ kind: "revoke", runnerId }, { onSuccess: close });
    else if (valid.success)
      change.mutate({ kind: "rename", runnerId, displayName: valid.data }, { onSuccess: close });
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !change.isPending) close();
      }}
    >
      <SettingsDialogForm
        onCloseAutoFocus={onCloseAutoFocus}
        title={revoke ? `Revoke access for ${displayName}?` : "Rename runner"}
        submitLabel={revoke ? "Revoke runner" : "Save name"}
        destructiveIcon={revoke ? Unplug : undefined}
        pending={change.isPending}
        canSubmit={revoke || (valid.success && valid.data !== runner.registeredName)}
        error={change.error?.message}
        onSubmit={submit}
      >
        {revoke ? (
          <Alert variant="warning" role="note">
            <AlertDescription>{runnerRevocationWarning}</AlertDescription>
          </Alert>
        ) : (
          <div className="grid gap-2">
            <Label htmlFor={id}>Runner name</Label>
            <Input
              id={id}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
              maxLength={128}
              autoComplete="off"
              aria-invalid={!valid.success}
            />
            {!valid.success && (
              <p role="alert" className="text-xs text-destructive">
                Enter a runner name.
              </p>
            )}
          </div>
        )}
      </SettingsDialogForm>
    </Dialog>
  );
}

const runnerActionClassName = "@max-[25rem]:order-1 @max-[25rem]:h-11 @max-[25rem]:w-full";

function ReconnectRunner({ name }: { name: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" size="sm" variant="outline" className={runnerActionClassName}>
          <Terminal /> Reconnect <ChevronDown className="size-3.5 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Reconnect runner"
        onOpenAutoFocus={focusDialogContent}
        className="grid w-[22rem] max-w-[var(--radix-popover-content-available-width)] gap-3 p-4"
      >
        <p className="text-sm font-medium break-words">{name} is offline</p>
        <p className="text-sm text-muted-foreground">{runnerReconnectGuide.running}</p>
        <p className="text-sm text-muted-foreground">{runnerReconnectGuide.stopped}</p>
        <RunnerCommand command={runnerStartCommand("npx")} />
      </PopoverContent>
    </Popover>
  );
}

function RunnerIdentity({ runner }: { runner: DisplayRunner }) {
  const { displayName } = runner;
  return (
    <>
      <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-border bg-muted/50 text-muted-foreground">
        <RunnerIcon status={runner.status} className="size-5" />
      </span>
      <span className="grid min-w-0 flex-1 gap-1">
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="truncate text-sm font-medium" title={displayName}>
            {displayName}
          </span>
          <RunnerAvailability runner={runner} />
        </span>
        <span className="text-xs text-muted-foreground">{runnerDetails(runner)}</span>
      </span>
    </>
  );
}

export function SettingsRunnerRow({
  runner,
  change,
  next,
  onRecover,
  onForget,
  repositories,
}: RowProps) {
  const { trigger, onCloseAutoFocus } = useSettingsDialogFocus();
  const { editor, show, close } = useSettingsEditor<"rename" | "revoke">();
  const { runnerId, kind, displayName, status } = runner;
  const { copyToClipboard } = useCopyToClipboard({ successMessage: "Runner ID copied" });
  const canRevoke = kind === "remote" && status !== "revoked";
  const dismiss = () => {
    change.reset();
    close();
  };
  return (
    <div className="@container grid min-w-0 gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        {repositories ? (
          <div className="grid min-w-0 gap-1 @max-[25rem]:flex @max-[25rem]:flex-1 @max-[25rem]:items-center @max-[25rem]:gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold @max-[25rem]:sr-only">Connection</h3>
              <Badge variant="outline" className={connectionBadge[status]}>
                {runnerStatusLabel(runner)}
              </Badge>
            </div>
            <span className="text-xs text-muted-foreground">{runnerDetails(runner)}</span>
          </div>
        ) : (
          <RunnerIdentity runner={runner} />
        )}
        <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2 @max-[25rem]:contents">
          {repositories && <SettingsRunnerFavorites runner={runner} settings={repositories} />}
          {kind === "remote" && status === "offline" && <ReconnectRunner name={displayName} />}
          {status === "revoked" && (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className={runnerActionClassName}
                disabled={change.isPending}
                onClick={(event) => onRecover(event.currentTarget, runnerId)}
              >
                <KeyRound />
                Reconnect
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructiveSoft"
                className={runnerActionClassName}
                disabled={change.isPending}
                onClick={(event) => onForget(event.currentTarget, runner)}
              >
                <Trash2 />
                Forget runner
              </Button>
            </>
          )}
          {next && status === "online" && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className={runnerActionClassName}
              disabled={change.isPending || next.disabled}
              onClick={() => next.onSelect(runnerId)}
            >
              <FolderGit2 /> {next.label}
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                ref={trigger}
                type="button"
                size="icon"
                variant="ghost"
                className="size-8 text-muted-foreground @max-[25rem]:size-10"
                disabled={change.isPending}
                aria-label={`Manage ${displayName}`}
              >
                <EllipsisVertical />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => show("rename")}>
                <Pencil />
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void copyToClipboard(runnerId)} title={runnerId}>
                <Copy />
                Copy runner ID
              </DropdownMenuItem>
              {canRevoke && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => show("revoke")}>
                    <Unplug />
                    Revoke access
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {editor && (
          <RunnerEditDialog
            key={editor.key}
            onCloseAutoFocus={onCloseAutoFocus}
            runner={runner}
            change={change}
            open={editor.open}
            operation={editor.value}
            close={dismiss}
          />
        )}
      </div>
      {runner.reason && <p className="break-words text-xs text-warning-muted">{runner.reason}</p>}
    </div>
  );
}
