import type {
  RuntimeKind,
  RuntimeProfileId,
  SessionMcpOptionsTarget,
  SessionMcpServerOption,
  SessionMcpServerOverrides,
} from "@openducktor/contracts";
import { useSessionMcpCapability } from "@openducktor/frontend-core/session-mcp/session-mcp-capabilities";
import {
  compactSessionMcpOverrides,
  countSessionMcpOverrides,
  effectiveSessionMcpEnabled,
  toggleSessionMcpOverride,
} from "@openducktor/frontend-core/session-mcp/session-mcp-overrides";
import { useSessionMcpOptions } from "@openducktor/frontend-core/session-mcp/session-mcp-queries";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { ChevronDown, Plug, RotateCcw } from "lucide-react";
import { type ReactElement, useId, useState } from "react";
import { useNavigate } from "react-router";
import { CssPresenceReveal } from "@/components/ui/css-presence-reveal";
import { cn } from "@/lib/utils";
import { AGENT_ASSETS_PATH } from "@/pages";
import { EditableServerRow } from "./session-mcp-control";
import { SessionMcpQueryState } from "./session-mcp-popover";

export type SessionMcpAccordionFieldProps = {
  /** The checkout of the workspace on the runner that runs the session. */
  workspace: WorkspaceCheckoutRef | null;
  runtimeKind: RuntimeKind | null;
  runtimeProfileId?: RuntimeProfileId | undefined;
  target: SessionMcpOptionsTarget | null;
  overrides: SessionMcpServerOverrides | undefined;
  onChangeOverrides: (next: SessionMcpServerOverrides | undefined) => void;
  disabled?: boolean;
  onNavigateAway?: (() => void) | undefined;
};

function AccordionTriggerSummary({
  isPending,
  isError,
  servers,
  enabledNames,
  expanded,
}: {
  isPending: boolean;
  isError: boolean;
  servers: readonly SessionMcpServerOption[];
  enabledNames: readonly string[];
  expanded: boolean;
}): ReactElement {
  if (isPending) {
    return <span className="h-3 w-24 rounded bg-muted" aria-hidden="true" />;
  }
  if (isError) {
    return <span className="truncate text-destructive-muted">Failed to load MCP servers</span>;
  }
  if (servers.length === 0) {
    return <span className="truncate text-muted-foreground">No MCP servers configured</span>;
  }
  return (
    <>
      <span className="shrink-0 font-medium text-foreground tabular-nums">
        {enabledNames.length} of {servers.length} enabled
      </span>
      {!expanded && enabledNames.length > 0 ? (
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          {enabledNames.join(", ")}
        </span>
      ) : null}
    </>
  );
}

export function SessionMcpAccordionField({
  workspace,
  runtimeKind,
  runtimeProfileId,
  target,
  overrides,
  onChangeOverrides,
  disabled = false,
  onNavigateAway,
}: SessionMcpAccordionFieldProps): ReactElement | null {
  const supported = useSessionMcpCapability();
  if (!supported) return null;
  return (
    <SessionMcpAccordionFieldBody
      workspace={workspace}
      runtimeKind={runtimeKind}
      runtimeProfileId={runtimeProfileId}
      target={target}
      overrides={overrides}
      onChangeOverrides={onChangeOverrides}
      disabled={disabled}
      onNavigateAway={onNavigateAway}
    />
  );
}

function listHeightFor(count: number) {
  if (count <= 2) return "h-22";
  if (count === 3) return "h-32";
  if (count === 4) return "h-42";
  return "h-52";
}

function SessionMcpAccordionFieldBody({
  workspace,
  runtimeKind,
  runtimeProfileId,
  target,
  overrides,
  onChangeOverrides,
  disabled = false,
  onNavigateAway,
}: SessionMcpAccordionFieldProps): ReactElement {
  const navigate = useNavigate();
  const labelId = useId();
  const summaryId = useId();
  // Choose the list height once per expansion so a runner switch cannot resize the dialog.
  const [listHeight, setListHeight] = useState<string | null>(null);
  const expanded = listHeight !== null;
  const [prefetched, setPrefetched] = useState(false);
  const { optionsQuery, connectionsByName } = useSessionMcpOptions({
    workspace,
    runtimeKind,
    runtimeProfileId,
    target,
    enabled: true,
    loadConnections: expanded || prefetched,
  });

  const compacted = compactSessionMcpOverrides(overrides);
  const overrideCount = countSessionMcpOverrides(compacted);
  const servers = optionsQuery.data?.servers ?? [];
  const enabledNames = servers
    .filter((option) => effectiveSessionMcpEnabled(compacted, option))
    .map((option) => option.name);
  const triggerDisabled = disabled || runtimeKind === null;

  const handleOpenAgentAssets = (): void => {
    setListHeight(null);
    onNavigateAway?.();
    void navigate(AGENT_ASSETS_PATH);
  };

  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span id={labelId} className="text-sm font-medium text-foreground">
          MCP servers
        </span>
        {overrideCount > 0 ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChangeOverrides(undefined)}
            className="-my-0.5 inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            Reset
          </button>
        ) : null}
      </div>

      <div className="overflow-hidden rounded-md border border-input bg-card transition-colors has-[>button:focus-visible]:border-ring">
        <button
          type="button"
          data-testid="session-mcp-trigger"
          aria-labelledby={`${labelId} ${summaryId}`}
          aria-expanded={expanded}
          aria-busy={optionsQuery.isPending}
          disabled={triggerDisabled}
          onPointerEnter={() => setPrefetched(true)}
          onFocus={() => setPrefetched(true)}
          onClick={() => setListHeight(expanded ? null : listHeightFor(servers.length))}
          className={cn(
            "flex h-9 w-full items-center justify-between gap-2 px-3 text-left text-sm transition-colors hover:bg-accent/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
          )}
        >
          <span id={summaryId} className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
            <Plug className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <AccordionTriggerSummary
              isPending={optionsQuery.isPending}
              isError={optionsQuery.isError}
              servers={servers}
              enabledNames={enabledNames}
              expanded={expanded}
            />
          </span>
          <span className="flex shrink-0 items-center gap-2">
            {overrideCount > 0 ? (
              <span
                data-testid="session-mcp-override-count"
                className="rounded-md border border-border bg-secondary px-1.5 py-0.5 text-[11px] font-medium leading-none tabular-nums text-secondary-foreground"
              >
                {overrideCount} changed
              </span>
            ) : null}
            <ChevronDown
              className={cn(
                "size-4 shrink-0 text-muted-foreground transition-transform duration-150",
                expanded && "rotate-180",
              )}
              aria-hidden="true"
            />
          </span>
        </button>

        <CssPresenceReveal open={expanded}>
          <div className={cn("overflow-y-auto border-t border-border", listHeight)}>
            {optionsQuery.data?.note ? (
              <p className="border-b border-border/70 bg-muted/35 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
                {optionsQuery.data.note}
              </p>
            ) : null}
            <div className="p-1.5">
              <SessionMcpQueryState
                isPending={optionsQuery.isPending}
                isError={optionsQuery.isError}
                error={optionsQuery.error}
                onRetry={() => {
                  void optionsQuery.refetch();
                }}
                loadingLabel="Loading MCP servers…"
                isEmpty={servers.length === 0}
                emptyLabel="No MCP servers configured for this runtime."
              >
                <ul className="space-y-0.5">
                  {servers.map((option) => (
                    <EditableServerRow
                      key={option.name}
                      option={option}
                      runtimeNote={optionsQuery.data?.note}
                      enabled={effectiveSessionMcpEnabled(compacted, option)}
                      overridden={
                        option.lockedReason === null && compacted?.[option.name] !== undefined
                      }
                      connection={connectionsByName.get(option.name)}
                      disabled={disabled}
                      onToggle={(nextEnabled) =>
                        onChangeOverrides(toggleSessionMcpOverride(compacted, option, nextEnabled))
                      }
                      onOpenAgentAssets={handleOpenAgentAssets}
                    />
                  ))}
                </ul>
              </SessionMcpQueryState>
            </div>
          </div>
        </CssPresenceReveal>
      </div>
    </div>
  );
}
