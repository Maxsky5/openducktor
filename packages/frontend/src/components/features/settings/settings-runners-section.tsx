import type { DisplayRunner } from "@openducktor/core";
import { runnerNameSchema, type RunnerTokenIssued } from "@openducktor/contracts";
import {
  runnerRegistrationWarning,
  runnerRevocationWarning,
  useRunnerManagement,
} from "@openducktor/frontend-core/queries/runner-management";
import { Check, Copy, LoaderCircle, Plus, RefreshCw } from "lucide-react";
import { useId, useState } from "react";
import { RunnerStatus } from "@/components/features/runners/runner-picker";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogHeader,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";

type Manage = ReturnType<typeof useRunnerManagement>;
function IssuedToken({
  token,
  onClose,
  recovery,
}: {
  token: RunnerTokenIssued;
  onClose: () => void;
  recovery: boolean;
}) {
  const { copied, copyToClipboard } = useCopyToClipboard({
    successMessage: "Registration token copied",
  });
  const id = useId();
  const warning = runnerRegistrationWarning(token.serverUrl);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{recovery ? "Recovery token" : "Registration token"}</DialogTitle>
          <DialogDescription>
            Copy this token now. It appears only once and expires at{" "}
            {new Date(token.expiresAtMs).toLocaleString()}.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="grid gap-4 text-sm">
          <div className="grid gap-1">
            <span className="text-muted-foreground">Server</span>
            <code className="select-text break-all">{token.serverUrl}</code>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={id}>Token</Label>
            <div className="flex items-center gap-2">
              <Input
                id={id}
                readOnly
                value={token.token}
                className="font-mono"
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button
                variant="outline"
                aria-label="Copy registration token"
                size="icon"
                onClick={() => void copyToClipboard(token.token)}
              >
                {copied ? <Check /> : <Copy />}
              </Button>
            </div>
          </div>
          <p>
            {recovery
              ? "Use the original runner profile and data folder."
              : "Run this command on the machine that will run your agents."}{" "}
            Replace the server address and token.
          </p>
          <code className="select-text break-words rounded-lg bg-muted p-3 text-xs">
            openducktor runner --server &lt;url&gt; --token &lt;token&gt;
          </code>
          {warning ? <p className="text-sm text-warning-muted">{warning}</p> : null}
          <p className="text-xs text-muted-foreground">
            Token ID <span className="select-text font-mono">{token.tokenId}</span>
          </p>
        </DialogBody>
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Machine({ row, manage }: { row: DisplayRunner; manage: Manage }) {
  const [editing, setEditing] = useState<"name" | "revoke" | null>(null);
  const [name, setName] = useState(row.registeredName);
  const { change } = manage;
  const { runnerId, displayName, registeredName, status } = row;
  const pending = change.isPending;
  const valid = runnerNameSchema.safeParse(name);
  const submit = (request: Parameters<typeof change.mutate>[0]) =>
    change.mutate(request, { onSuccess: () => setEditing(null) });
  const close = () => {
    setEditing(null);
    change.reset();
  };
  const id = useId();
  return (
    <li className="grid min-w-0 gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <RunnerStatus runner={row} className="text-sm font-medium text-foreground" />
          <span className="text-xs text-muted-foreground">
            {[row.kind === "embedded" ? "Embedded" : "Remote", row.platform, row.appVersion]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <span className="select-text break-all font-mono text-xs text-muted-foreground">
            {runnerId}
          </span>
          {row.reason ? <p className="text-xs text-warning-muted">{row.reason}</p> : null}
        </div>
        {!editing ? (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => {
                setName(registeredName);
                setEditing("name");
              }}
            >
              Rename
            </Button>
            {status === "revoked" ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => submit({ kind: "token", runnerId })}
              >
                Create recovery token
              </Button>
            ) : row.kind === "remote" ? (
              <Button
                type="button"
                size="sm"
                variant="destructiveSoft"
                disabled={pending}
                onClick={() => setEditing("revoke")}
              >
                Revoke access
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {editing === "name" ? (
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid.success) submit({ kind: "rename", runnerId, displayName: valid.data });
          }}
        >
          <Label htmlFor={id}>Runner name</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id={id}
              className="min-w-40 flex-1"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={128}
              disabled={pending}
            />
            <Button type="button" size="sm" variant="outline" onClick={close} disabled={pending}>
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={pending || !valid.success || valid.data === registeredName}
            >
              Save name
            </Button>
          </div>
        </form>
      ) : editing === "revoke" ? (
        <div className="grid gap-2 rounded-lg border border-destructive-border bg-destructive-surface p-3">
          <h4 className="text-sm font-medium">Revoke access for {displayName}?</h4>
          <p className="text-xs">{runnerRevocationWarning}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="outline" onClick={close} disabled={pending}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={() => submit({ kind: "revoke", runnerId })}
              disabled={pending}
            >
              Revoke runner
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

export function SettingsRunnersSection() {
  const manage = useRunnerManagement();
  const { list, tokens, change, issued } = manage;
  if (!manage.supported) return <p className="p-4 text-sm">Update the server to manage runners.</p>;
  const pending = change.isPending;
  const runners = list.data?.runners ?? [];
  return (
    <div className="grid min-w-0 gap-5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid max-w-lg gap-1.5">
          <h3 className="text-sm font-semibold">Runners</h3>
          <p className="text-xs text-muted-foreground">
            A runner starts agents, terminals and Git on its machine. Create a token to connect
            another machine.
          </p>
        </div>
        <Button size="sm" disabled={pending} onClick={() => change.mutate({ kind: "token" })}>
          <Plus />
          Create registration token
        </Button>
      </div>
      {pending ? (
        <div className="flex items-center gap-2 text-sm" role="status">
          <LoaderCircle className="size-4 animate-spin" />
          Updating runners…
        </div>
      ) : null}
      {change.error ? (
        <p role="alert" className="text-sm text-destructive">
          {change.error.message}
        </p>
      ) : null}
      {list.error ? (
        <div role="alert" className="text-sm text-destructive">
          {list.error.message}{" "}
          <Button size="sm" variant="outline" onClick={() => void list.refetch()}>
            Retry
          </Button>
        </div>
      ) : list.isPending ? (
        <p role="status">Loading runners…</p>
      ) : runners.length ? (
        <ul className="grid divide-y divide-border rounded-xl border border-border bg-card">
          {runners.map((row) => (
            <Machine key={row.runnerId} row={row} manage={manage} />
          ))}
        </ul>
      ) : (
        <p className="rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">
          No runners registered. Start a runner with the token to continue.
        </p>
      )}
      <section className="grid gap-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Unused registration tokens</h3>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void tokens.refetch()}
            disabled={tokens.isFetching || pending}
          >
            <RefreshCw />
            Refresh
          </Button>
        </div>
        {tokens.error ? (
          <p role="alert" className="text-sm text-destructive">
            {tokens.error.message}
          </p>
        ) : null}
        {tokens.data?.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No unused tokens. Each token works once for 15 minutes.
          </p>
        ) : null}
        {tokens.data?.map((token) => (
          <div
            key={token.tokenId}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-xs"
          >
            <div className="grid min-w-0 gap-1">
              <span>
                {token.targetRunnerId
                  ? `Recover ${runners.find((row) => row.runnerId === token.targetRunnerId)?.displayName ?? token.targetRunnerId}`
                  : "New runner"}{" "}
                · Expires {new Date(token.expiresAtMs).toLocaleString()}
              </span>
              <code className="select-text break-all text-muted-foreground">{token.tokenId}</code>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => change.mutate({ kind: "revokeToken", tokenId: token.tokenId })}
            >
              Revoke token
            </Button>
          </div>
        ))}
      </section>
      {issued ? (
        <IssuedToken
          token={issued}
          onClose={manage.dismissToken}
          recovery={change.variables?.kind === "token" && !!change.variables.runnerId}
        />
      ) : null}
    </div>
  );
}
