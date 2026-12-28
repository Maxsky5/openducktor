import type { RemoteAccessBridge } from "@openducktor/contracts";
import {
  runnerRegistration,
  runnerLaunchers,
  type RunnerLauncher,
  type RunnerManagement,
} from "@openducktor/frontend-core/queries/runner-management";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  FolderGit2,
  Radio,
  RefreshCw,
  TriangleAlert,
  X,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { RemoteAccessFailure } from "@/components/features/remote-control/remote-access-failure";
import { usePairingCountdown } from "@/components/features/remote-control/use-pairing-window";
import { Button } from "@/components/ui/button";
import { CopyIconButton } from "@/components/ui/copy-icon-button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ToggleTabs, ToggleTabsItem } from "@/components/ui/toggle-tabs";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { useRemoteAccessSetup } from "@/state/operations/remote-access";
import { RemoteAccessForm } from "./settings-remote-access-form";
import type { RunnerNextStep } from "./settings-runners-section";

export function RunnerNetworkStep({
  bridge,
  pending,
  onEnabled,
  onCancel,
}: {
  bridge: RemoteAccessBridge;
  pending: boolean;
  onEnabled: () => void;
  onCancel: () => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const setup = useRemoteAccessSetup(bridge, onEnabled);
  const busy = pending || setup.pending;
  return (
    <>
      <DialogHeader className="border-b border-border p-4 sm:px-5">
        <DialogTitle>Enable Remote control</DialogTitle>
        <DialogDescription>
          Choose a private network or VPN that both computers use. For an HTTPS proxy, enter its
          address in Advanced.
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="grid min-h-0 gap-3 overflow-y-auto p-4 sm:px-5">
        {setup.message && <RemoteAccessFailure setup={setup} />}
        <RemoteAccessForm setup={setup} ref={form} />
      </DialogBody>
      <DialogFooter className="mt-0 border-t border-border p-4 sm:px-5">
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          <X /> Cancel
        </Button>
        <Button
          type="button"
          disabled={busy || !setup.status || setup.state?.failure?.code === "function_unavailable"}
          onClick={() => form.current?.requestSubmit()}
        >
          {busy ? <Spinner className="size-4" /> : <Radio />}
          Enable Remote control
        </Button>
      </DialogFooter>
    </>
  );
}

function CopyButton({ item, value }: { item: string; value: string }) {
  const { copied, copyToClipboard } = useCopyToClipboard({ successMessage: "Copied to clipboard" });
  const label = `Copy ${item}`;
  return (
    <CopyIconButton
      copied={copied}
      ariaLabel={label}
      tooltipLabel={label}
      tooltipSide="top"
      className="shrink-0 border-0 bg-transparent shadow-none hover:bg-transparent"
      onClick={() => void copyToClipboard(value)}
    />
  );
}

export function RunnerCommand({ command }: { command: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-muted/50 py-2 pl-3 pr-2">
      <code className="min-w-0 flex-1 select-text wrap-anywhere hyphens-none text-balance text-xs leading-5">
        {command}
      </code>
      <CopyButton item="command" value={command} />
    </div>
  );
}

function TokenExpiry({ expiresAtMs }: { expiresAtMs: number }) {
  const remaining = usePairingCountdown(new Date(expiresAtMs).toISOString());
  const seconds = Math.ceil(remaining / 1000);
  return (
    <span
      role="timer"
      aria-label="Token expiry"
      className="text-xs tabular-nums text-muted-foreground"
    >
      Expires in {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>
  );
}

function RegistrationSteps({
  token,
  waiting,
}: {
  token: NonNullable<RunnerManagement["issued"]>;
  waiting: boolean;
}) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const [launcher, setLauncher] = useState<RunnerLauncher>("npx");
  const { warning, command, installHint } = runnerRegistration(token.serverUrl, launcher);
  const Visibility = visible ? EyeOff : Eye;
  return (
    <>
      <DialogHeader className="border-b border-border p-4 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <DialogTitle>
            {token.targetRunnerId ? "Reconnect runner" : "Connect a runner"}
          </DialogTitle>
          {waiting && (
            <Badge variant="secondary" role="status" className="gap-1.5 py-1 text-muted-foreground">
              <Spinner className="size-3" /> Waiting for connection
            </Badge>
          )}
        </div>
        <DialogDescription>Requires Git and Node.js 24.14 or later.</DialogDescription>
      </DialogHeader>
      <DialogBody className="grid min-h-0 gap-4 overflow-y-auto p-4 sm:gap-5 sm:px-5">
        <section className="grid min-w-0 gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium">1. Run on the other computer</h3>
            <ToggleTabs value={launcher} onValueChange={setLauncher} aria-label="Run with">
              {runnerLaunchers.map(({ value, label }) => (
                <ToggleTabsItem key={value} value={value} className="max-sm:px-2">
                  {label}
                </ToggleTabsItem>
              ))}
            </ToggleTabs>
          </div>
          {warning && (
            <Alert variant="warning" role="note">
              <TriangleAlert aria-hidden />
              <AlertDescription className="max-sm:text-xs max-sm:leading-relaxed">
                {warning}
              </AlertDescription>
            </Alert>
          )}
          <RunnerCommand command={command} />
          <p className="text-xs leading-relaxed text-muted-foreground">
            {installHint}
            {token.targetRunnerId &&
              " Use the original profile or config directory to keep the same runner ID."}
          </p>
        </section>
        <section className="grid min-w-0 gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label htmlFor={id}>2. Paste the token</Label>
            <TokenExpiry expiresAtMs={token.expiresAtMs} />
          </div>
          <div className="flex min-w-0 items-center gap-1 rounded-lg border border-border bg-muted/50 py-2 pl-3 pr-2">
            <Input
              embedded
              id={id}
              readOnly
              type={visible ? "text" : "password"}
              value={token.token}
              className="h-7 min-w-0 flex-1 select-text rounded-sm px-0 font-mono text-xs focus-visible:ring-2 focus-visible:ring-ring"
              autoComplete="off"
              spellCheck={false}
              onFocus={(event) => event.currentTarget.select()}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground"
              aria-label={visible ? "Hide token" : "Show token"}
              onClick={() => setVisible(!visible)}
            >
              <Visibility />
            </Button>
            <CopyButton item="registration token" value={token.token} />
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            The terminal hides your input. Press Enter and leave it open.
          </p>
        </section>
      </DialogBody>
    </>
  );
}

function ConnectionStatus({
  manage,
  next,
}: {
  manage: RunnerManagement;
  next?: RunnerNextStep | undefined;
}) {
  const { result, dismissToken, list, tokens } = manage;
  if (!result) return null;
  const { connected, title, message } = result;
  const failed = list.error ?? tokens.error;
  return (
    <>
      <DialogHeader className="border-b border-border p-4 sm:px-5">
        <DialogTitle className="flex min-w-0 items-center gap-2" aria-live="polite">
          {connected && <CheckCircle2 className="size-5 shrink-0 text-success-muted" />}
          {title}
        </DialogTitle>
        <DialogDescription className="break-words">{message}</DialogDescription>
      </DialogHeader>
      {failed && (
        <p role="alert" className="p-4 text-sm text-destructive sm:px-5">
          {failed.message}
        </p>
      )}
      <DialogFooter className="mt-0 flex-row flex-wrap p-4 sm:px-5">
        <Button type="button" variant="outline" onClick={dismissToken}>
          <X /> Close
        </Button>
        {connected && next && (
          <Button
            type="button"
            disabled={next.disabled}
            onClick={() => {
              dismissToken();
              next.onSelect(connected.runnerId);
            }}
          >
            <FolderGit2 /> {next.label}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

export function RunnerConnectionStep({
  manage,
  next,
}: {
  manage: RunnerManagement;
  next?: RunnerNextStep | undefined;
}) {
  const { issued, result, tokens, list, dismissToken } = manage;
  if (!issued) return null;
  if (result) return <ConnectionStatus manage={manage} next={next} />;
  const failed = list.error ? list : tokens.error ? tokens : null;
  return (
    <>
      <RegistrationSteps key={issued.tokenId} token={issued} waiting={!failed} />
      {failed && (
        <Alert variant="destructive" className="mx-4 mb-4 w-auto flex-wrap items-center sm:mx-5">
          <AlertDescription>Cannot check the connection. {failed.error?.message}</AlertDescription>
          <Button type="button" size="sm" variant="outline" onClick={() => void failed.refetch()}>
            <RefreshCw /> Retry
          </Button>
        </Alert>
      )}
      <DialogFooter className="mt-0 flex-row border-t border-border p-4 sm:px-5">
        <Button type="button" variant="outline" onClick={dismissToken}>
          <X /> Close
        </Button>
      </DialogFooter>
    </>
  );
}
