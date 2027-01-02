import {
  type RunnerChange,
  type RunnerManagement,
  useRunnerManagement,
} from "@openducktor/frontend-core/queries/runner-management";
import type { DisplayRunner } from "@openducktor/core";
import { useBranchUpdates } from "@openducktor/frontend-core/git/use-branch-auto-update";
import { KeyRound, LoaderCircle, Plus, RefreshCw, Unplug } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useSettingsDialogFocus } from "./use-settings-dialog-focus";
import { useDialogEditor } from "@/components/ui/use-dialog-editor";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useLocalHost } from "@/components/layout/host-connection";
import { useRemoteAccess } from "@/state/remote-access-provider";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { RunnerConnectionStep, RunnerNetworkStep } from "./runner-connection-dialog";
import { RunnerForgetDialog } from "./runner-forget-dialog";
import { SettingsRunnerRow } from "./settings-runner-row";
import { SettingsListEditor } from "./settings-list-editor";
import { RunnerIcon } from "@/components/features/runners/runner-owner";
import { RunnerResourcesSection } from "@/components/features/runners/runner-resources";
import { runnerStatusLabel } from "@openducktor/frontend-core/connection/runner-selection";
import { RunnerRepositories, type RunnerRepositorySettings } from "./settings-runner-repositories";

export type RunnerNextStep = {
  label: string;
  disabled: boolean;
  onSelect: (runnerId: string) => void;
};

function PendingTokens({ manage }: { manage: RunnerManagement }) {
  const { tokens, list, change } = manage;
  if (tokens.error) {
    return (
      <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
        {tokens.error.message}
        <Button type="button" size="sm" variant="outline" onClick={() => void tokens.refetch()}>
          <RefreshCw /> Retry
        </Button>
      </div>
    );
  }
  if (!tokens.data?.length) return null;
  return (
    <section className="grid gap-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Pending connections</h3>
        <Button
          type="button"
          size="icon"
          className="size-8 text-muted-foreground"
          variant="ghost"
          aria-label="Refresh pending connections"
          title="Refresh pending connections"
          onClick={() => void tokens.refetch()}
          disabled={tokens.isFetching || change.isPending}
        >
          <RefreshCw />
        </Button>
      </div>
      <ul className="divide-y divide-border rounded-xl border border-border">
        {tokens.data.map((token) => {
          const runner = list.data?.runners.find((row) => row.runnerId === token.targetRunnerId);
          const revoking =
            change.isPending &&
            change.variables.kind === "revokeToken" &&
            change.variables.tokenId === token.tokenId;
          return (
            <li
              key={token.tokenId}
              className="flex min-w-0 flex-wrap items-center gap-3 px-4 py-3 text-xs"
            >
              <KeyRound className="size-4 text-muted-foreground" aria-hidden />
              <div className="grid min-w-0 flex-1 gap-1">
                <span className="truncate text-sm font-medium">
                  {token.targetRunnerId
                    ? `Reconnect ${runner?.displayName ?? token.targetRunnerId}`
                    : "New runner"}
                </span>
                <span className="text-muted-foreground">
                  Expires at {new Date(token.expiresAtMs).toLocaleTimeString()} ·{" "}
                  <code className="select-text" title={token.tokenId}>
                    {token.tokenId.slice(0, 8)}
                  </code>
                </span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={change.isPending}
                onClick={() => change.mutate({ kind: "revokeToken", tokenId: token.tokenId })}
              >
                {revoking ? <LoaderCircle className="animate-spin" /> : <Unplug />}Revoke token
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function RunnerList({
  manage,
  next,
  selectedId,
  children,
  repositories,
  connect,
  forget,
}: {
  manage: RunnerManagement;
  selectedId: string | null;
  children: ReactNode;
  next?: RunnerNextStep | undefined;
  repositories?: RunnerRepositorySettings | undefined;
  connect: (button: HTMLButtonElement, runnerId?: string) => void;
  forget: (button: HTMLButtonElement, runner: DisplayRunner) => void;
}) {
  const { list, change } = manage;
  const branchUpdates = useBranchUpdates(
    (repositories?.workspaces ?? []).map(({ workspaceId }) => workspaceId),
  );
  if (list.isPending)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading runners…
      </p>
    );
  if (list.error)
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
        {list.error.message}
        <Button type="button" size="sm" variant="outline" onClick={() => void list.refetch()}>
          <RefreshCw /> Retry
        </Button>
      </div>
    );
  const { runners } = list.data;
  const selected = runners.find((row) => row.runnerId === selectedId) ?? runners[0];
  const requesting = change.isPending && change.variables.kind === "token";
  const add = (
    <Button
      type="button"
      size="sm"
      className="max-md:h-10"
      aria-label="Connect runner"
      disabled={change.isPending || repositories?.saving}
      onClick={(event) => connect(event.currentTarget)}
    >
      {requesting ? <LoaderCircle className="animate-spin" /> : <Plus />}
      <span>
        Connect<span className="max-sm:hidden"> runner</span>
      </span>
    </Button>
  );
  if (!selected)
    return (
      <div className="grid gap-6 p-5">
        <div className="grid justify-items-center gap-4 py-6 text-center">
          <span className="grid size-12 place-items-center rounded-xl bg-muted text-muted-foreground">
            <RunnerIcon status={undefined} className="size-6" />
          </span>
          <h3 className="font-semibold">Connect your first runner</h3>
          {add}
        </div>
        {children}
      </div>
    );
  if (repositories && next)
    return (
      <SettingsListEditor
        title="Runners"
        headerAction={add}
        items={runners.map((row) => {
          const needsAttention = branchUpdates.hasProblem(row.runnerId);
          return {
            id: row.runnerId,
            label: row.displayName,
            icon: (
              <RunnerIcon status={row.status} attention={needsAttention ? "warning" : undefined} />
            ),
            description: needsAttention
              ? `${runnerStatusLabel(row)}, a branch update needs attention`
              : runnerStatusLabel(row),
          };
        })}
        selectedId={selected.runnerId}
        onSelect={next.onSelect}
        disabled={change.isPending || repositories.saving}
      >
        <div className="grid min-w-0 gap-6 sm:p-2">
          <SettingsRunnerRow
            repositories={repositories}
            runner={selected}
            change={change}
            onRecover={connect}
            onForget={forget}
          />
          <RunnerResourcesSection runner={selected} />
          <RunnerRepositories key={selected.runnerId} runner={selected} settings={repositories} />
          {children}
        </div>
      </SettingsListEditor>
    );
  return (
    <div className="grid min-w-0 gap-5 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">Runners</h3>
        {add}
      </div>
      <ul className="min-w-0 divide-y divide-border rounded-xl border border-border bg-card">
        {runners.map((runner) => (
          <li className="p-4" key={runner.runnerId}>
            <SettingsRunnerRow
              runner={runner}
              change={change}
              next={next}
              onRecover={connect}
              onForget={forget}
            />
          </li>
        ))}
      </ul>
      {children}
    </div>
  );
}

type ConnectRequest = Extract<RunnerChange, { kind: "token" }>;

type Props =
  | { repositories: RunnerRepositorySettings; next?: never }
  | { repositories?: never; next?: RunnerNextStep };

export function SettingsRunnersSection({ repositories, next }: Props) {
  const manage = useRunnerManagement();
  const { trigger, onCloseAutoFocus } = useSettingsDialogFocus();
  const localHost = useLocalHost();
  const { bridge, state } = useRemoteAccess();
  const [network, setNetwork] = useState<ConnectRequest | null>(null);
  const { change, issued, dismissToken } = manage;
  const forgetting = useDialogEditor<DisplayRunner>();
  const [runnerId, setRunnerId] = useState<string | null>(null);
  const step = repositories
    ? { label: "Set up repositories", disabled: false, onSelect: setRunnerId }
    : next;
  if (!manage.supported) return <p className="p-4 text-sm">Update the server to manage runners.</p>;
  const connect = (button: HTMLButtonElement, targetId?: string) => {
    trigger.current = button;
    const request: ConnectRequest = targetId
      ? { kind: "token", runnerId: targetId }
      : { kind: "token" };
    change.reset();
    if (localHost && bridge && state?.status !== "available") setNetwork(request);
    else change.mutate(request);
  };
  const forget = (button: HTMLButtonElement, runner: DisplayRunner) => {
    trigger.current = button;
    change.reset();
    forgetting.show(runner);
  };
  const showError =
    !network &&
    change.error &&
    (change.variables?.kind === "token" || change.variables?.kind === "revokeToken");
  return (
    <>
      <RunnerList
        manage={manage}
        next={step}
        selectedId={runnerId}
        repositories={repositories}
        connect={connect}
        forget={forget}
      >
        {showError && (
          <p role="alert" className="text-sm text-destructive">
            {change.error.message}
          </p>
        )}
        <PendingTokens manage={manage} />
      </RunnerList>
      {/* The row of the runner goes at once, so the section owns the dialog that closes after it. */}
      {forgetting.editor && (
        <RunnerForgetDialog
          key={forgetting.editor.key}
          runner={forgetting.editor.value}
          change={change}
          open={forgetting.editor.open}
          onCloseAutoFocus={onCloseAutoFocus}
          close={() => {
            change.reset();
            forgetting.close();
          }}
        />
      )}
      <Dialog
        open={!!network || !!issued}
        onOpenChange={(open) => {
          if (open || change.isPending) return;
          setNetwork(null);
          dismissToken();
        }}
      >
        <DialogContent
          onCloseAutoFocus={onCloseAutoFocus}
          closeButton={null}
          className={cn("overflow-hidden p-0", issued && !manage.result ? "max-w-3xl" : "max-w-lg")}
        >
          {bridge && network && !issued ? (
            <RunnerNetworkStep
              bridge={bridge}
              pending={change.isPending}
              onEnabled={() => change.mutate(network, { onSettled: () => setNetwork(null) })}
              onCancel={() => setNetwork(null)}
            />
          ) : (
            <RunnerConnectionStep manage={manage} next={step} />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
