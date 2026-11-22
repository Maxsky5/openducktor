import type {
  AgentAssetDefinition,
  AgentAssetMcpSignInResult,
  RuntimeKind,
  RuntimeMcpConnection,
} from "@openducktor/contracts";
import type {
  AgentAssetCell,
  AgentAssetConnection,
} from "@openducktor/frontend-core/agent-assets/agent-asset-rows";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useMutation } from "@tanstack/react-query";
import { CircleAlert, Info, Loader2, Lock, LogIn, Plus } from "lucide-react";
import { memo, type ReactElement, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useOpenExternalUrl } from "@/lib/open-external-url";
import { cn } from "@/lib/utils";
import { displayPath, runtimeLabel } from "./agent-asset-labels";
import { useAgentAssetScope } from "./agent-asset-scope";

const CONNECTION_LABELS = {
  connecting: "Connecting",
  connected: "Connected",
  failed: "Failed",
  needs_sign_in: "Needs sign-in",
  not_started: "Not started",
  disabled: "Not running",
} satisfies Record<RuntimeMcpConnection["state"], string>;

const CONNECTION_DOTS = {
  connecting: "bg-info-accent animate-pulse",
  connected: "bg-success-accent",
  failed: "bg-destructive-accent",
  needs_sign_in: "bg-warning-accent",
  not_started: "border border-muted-foreground/70",
  disabled: "border border-muted-foreground/70",
} satisfies Record<RuntimeMcpConnection["state"], string>;

const NOT_STARTED_HINT = "The runtime starts this server when an agent session uses it.";

const CONNECTION_ICONS = {
  failed: <CircleAlert className="size-3.5 shrink-0 text-destructive" aria-hidden />,
  needs_sign_in: <CircleAlert className="size-3.5 shrink-0 text-warning-accent" aria-hidden />,
} satisfies Partial<Record<RuntimeMcpConnection["state"], ReactNode>>;

export type AgentAssetAddAction = { run: () => void } | { reason: string };

function Hint({ text }: { text: string }): ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={text}
          className="-m-1 inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground/80 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Info className="size-3.5" aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs text-pretty">{text}</TooltipContent>
    </Tooltip>
  );
}

function ExplainedLabel({
  label,
  text,
  leading,
  className,
  labelClassName = "truncate",
}: {
  label: string;
  text: string;
  leading: ReactNode;
  className?: string | undefined;
  labelClassName?: string;
}): ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`${label}. ${text}`}
          className={cn(
            "-mx-1 inline-flex h-6 min-w-0 items-center gap-1.5 whitespace-nowrap rounded px-1 text-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
            className,
          )}
        >
          {leading}
          <span className={labelClassName}>{label}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs text-pretty">{text}</TooltipContent>
    </Tooltip>
  );
}

const dot = (className: string) => (
  <span className={cn("size-1.5 shrink-0 rounded-full", className)} aria-hidden />
);

function StatusLabel({
  dotClassName,
  label,
}: {
  dotClassName: string;
  label: string;
}): ReactElement {
  return (
    <span
      className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground"
      title={label}
    >
      {dot(dotClassName)}
      <span className={CONNECTION_LABEL}>{label}</span>
    </span>
  );
}

const CONNECTION_LABEL = "sr-only @[8.5rem]:not-sr-only @[8.5rem]:truncate";

const signInFailure = (
  error: Error | null,
  result: AgentAssetMcpSignInResult | undefined,
): string | null => {
  if (error) return errorMessage(error);
  return result?.outcome === "failed" ? result.message : null;
};

function SignInButton({
  runtimeKind,
  serverName,
}: {
  runtimeKind: RuntimeKind;
  serverName: string;
}): ReactElement {
  const { actions } = useAgentAssetScope();
  const openUrl = useOpenExternalUrl();
  const signIn = useMutation({
    mutationFn: () => actions.signIn({ runtimeKind, serverName, openUrl }),
    onSettled: () => actions.invalidateReads("mcp_server", runtimeKind),
  });
  const failure = signInFailure(signIn.error, signIn.data);
  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-6 gap-1 px-2 text-xs"
        disabled={signIn.isPending}
        onClick={() => signIn.mutate()}
        aria-label={`Sign in to ${serverName} with ${runtimeLabel(runtimeKind)}`}
      >
        {signIn.isPending ? (
          <Loader2 className="size-3 animate-spin" aria-hidden />
        ) : (
          <LogIn className="size-3" aria-hidden />
        )}
        {signIn.isPending ? "Waiting…" : "Sign in"}
      </Button>
      {failure ? <p className="text-xs text-destructive">{failure}</p> : null}
    </div>
  );
}

const connectionHint = (connection: RuntimeMcpConnection): string | null => {
  const signIn = connection.state === "needs_sign_in" ? connection.signIn : null;
  if (signIn?.via === "cli") return signIn.instructions;
  if (connection.state === "not_started") return NOT_STARTED_HINT;
  return connection.error;
};

function ConnectionState({
  runtimeKind,
  state,
}: {
  runtimeKind: RuntimeKind;
  state: AgentAssetConnection;
}): ReactElement {
  switch (state.status) {
    case "checking":
      return <StatusLabel dotClassName="animate-pulse bg-muted-foreground/40" label="Checking" />;
    case "unknown":
      return (
        <ExplainedLabel
          label="Unknown"
          text={`The connection state did not load: ${state.error}`}
          leading={dot("bg-muted-foreground/50")}
          labelClassName={CONNECTION_LABEL}
        />
      );
    case "known":
      return <KnownConnection runtimeKind={runtimeKind} connection={state.connection} />;
  }
}

function KnownConnection({
  runtimeKind,
  connection,
}: {
  runtimeKind: RuntimeKind;
  connection: RuntimeMcpConnection;
}): ReactElement {
  if (connection.state === "needs_sign_in" && connection.signIn?.via === "runtime") {
    return <SignInButton runtimeKind={runtimeKind} serverName={connection.name} />;
  }
  const hint = connectionHint(connection);
  const label = CONNECTION_LABELS[connection.state];
  const leading =
    connection.state === "failed" || connection.state === "needs_sign_in"
      ? CONNECTION_ICONS[connection.state]
      : dot(CONNECTION_DOTS[connection.state]);
  return hint ? (
    <ExplainedLabel label={label} text={hint} leading={leading} labelClassName={CONNECTION_LABEL} />
  ) : (
    <StatusLabel dotClassName={CONNECTION_DOTS[connection.state]} label={label} />
  );
}

function LockedSwitch({ enabled, reason }: { enabled: boolean; reason: string }): ReactElement {
  const state = enabled ? "On" : "Off";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`${state}. ${reason}`}
          className="inline-flex shrink-0 cursor-default rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
        >
          <span
            aria-hidden
            className={cn(
              "inline-flex h-5 w-9 items-center rounded-full border-2 border-transparent shadow-xs",
              enabled ? "bg-switch-checked/60" : "bg-muted-foreground/25 dark:bg-input",
            )}
          >
            <span
              className={cn(
                "flex size-4 items-center justify-center rounded-full bg-switch-thumb shadow-lg",
                enabled && "translate-x-4",
              )}
            >
              <Lock className="size-2.5 text-muted-foreground" strokeWidth={2.5} />
            </span>
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs text-pretty">{reason}</TooltipContent>
    </Tooltip>
  );
}

function ToggleSwitch({
  runtimeKind,
  definition,
  enabled,
}: {
  runtimeKind: RuntimeKind;
  definition: AgentAssetDefinition;
  enabled: boolean;
}): ReactElement {
  const { actions } = useAgentAssetScope();
  const change = useMutation({
    mutationFn: (next: boolean) =>
      actions.setEnabled({
        definition: { runtimeKind: runtimeKind, id: definition.id },
        kind: definition.kind,
        enabled: next,
      }),
    onError: (cause) =>
      toast.error(`Could not change ${definition.name}`, { description: errorMessage(cause) }),
    onSettled: () => actions.invalidateReads(definition.kind, runtimeKind),
  });
  return (
    <Switch
      checked={change.isPending && change.variables !== undefined ? change.variables : enabled}
      disabled={change.isPending}
      onCheckedChange={(next) => change.mutate(next)}
      aria-label={`${enabled ? "Disable" : "Enable"} ${definition.name} in ${runtimeLabel(runtimeKind)}`}
    />
  );
}

function PresentCell({
  runtimeKind,
  cell,
}: {
  runtimeKind: RuntimeKind;
  cell: Extract<AgentAssetCell, { state: "enabled" | "disabled" }>;
}): ReactElement {
  const { definition } = cell;
  const enabled = cell.state === "enabled";
  const { toggle, toggleReason } = definition.actions;
  const { repoPath } = useAgentAssetScope();
  return (
    <div className="flex min-w-0 items-center gap-1.5 @[8.5rem]:gap-2">
      <span className="inline-flex shrink-0 items-center @[8.5rem]:w-12">
        {toggle ? (
          <ToggleSwitch runtimeKind={runtimeKind} definition={definition} enabled={enabled} />
        ) : (
          <LockedSwitch
            enabled={enabled}
            reason={displayPath(
              toggleReason ?? "This runtime has no setting to turn it off.",
              repoPath,
            )}
          />
        )}
      </span>
      {definition.stateReason && (enabled || !toggle) && definition.stateReason !== toggleReason ? (
        <Hint text={displayPath(definition.stateReason, repoPath)} />
      ) : null}
      {enabled && cell.connection ? (
        <ConnectionState runtimeKind={runtimeKind} state={cell.connection} />
      ) : null}
    </div>
  );
}

export const AgentAssetRuntimeCell = memo(function AgentAssetRuntimeCell({
  runtimeKind,
  name,
  cell,
  add,
}: {
  runtimeKind: RuntimeKind;
  name: string;
  cell: AgentAssetCell;
  add: AgentAssetAddAction;
}): ReactElement {
  switch (cell.state) {
    case "loading":
      return (
        <span
          className="block h-2 w-12 animate-pulse rounded-full bg-muted-foreground/20"
          aria-busy
        />
      );
    case "not_available":
      return <span className="truncate text-xs text-muted-foreground">Not available</span>;
    case "not_present":
      return "run" in add ? (
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="-ml-[7px] size-7 border border-dashed border-transparent text-muted-foreground group-hover/row:border-border hover:border-primary/60 hover:text-foreground focus-visible:border-primary/60"
          onClick={add.run}
          aria-label={`Add ${name} to ${runtimeLabel(runtimeKind)}`}
          title={`Add to ${runtimeLabel(runtimeKind)}`}
        >
          <Plus className="size-3.5" aria-hidden />
        </Button>
      ) : (
        <span className="text-sm text-muted-foreground/35">
          <span aria-hidden>—</span>
          <span className="sr-only">{add.reason}</span>
        </span>
      );
    case "unused":
      return (
        <ExplainedLabel
          label="Not in use"
          text={cell.reason}
          leading={dot("bg-muted-foreground/40")}
          labelClassName={CONNECTION_LABEL}
        />
      );
    case "enabled":
    case "disabled":
      return <PresentCell runtimeKind={runtimeKind} cell={cell} />;
  }
});
