import type {
  AgentAssetMcpConnectionState,
  RuntimeKind,
  RuntimeProfileId,
  SessionLiveMcpServer,
  SessionMcpNotice,
  SessionMcpOptionsTarget,
  SessionMcpServerOption,
  SessionMcpServerOverrides,
  WorkspaceRef,
} from "@openducktor/contracts";
import type { SessionRef } from "@openducktor/core";
import { useSessionMcpCapability } from "@openducktor/frontend-core/session-mcp/session-mcp-capabilities";
import {
  compactSessionMcpOverrides,
  countSessionMcpOverrides,
  effectiveSessionMcpEnabled,
  SESSION_MCP_CONNECTION_STATE_LABEL,
  toggleSessionMcpOverride,
} from "@openducktor/frontend-core/session-mcp/session-mcp-overrides";
import {
  useReadOnlySessionMcp,
  useSessionMcpOptions,
} from "@openducktor/frontend-core/session-mcp/session-mcp-queries";
import { readTerminalText } from "@openducktor/frontend-core/sessions/messages/terminal-text";
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Copy,
  Plug,
  RotateCcw,
} from "lucide-react";
import { type ReactElement, useState } from "react";
import { useNavigate } from "react-router";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { cn } from "@/lib/utils";
import { AGENT_ASSETS_PATH } from "@/pages";
import { COMPOSER_QUIET_CONTROL_CLASS_NAME } from "../agent-chat/agent-chat-composer-surface";
import {
  McpStatusDot,
  McpStatusText,
  SessionMcpPopoverShell,
  SessionMcpQueryState,
} from "./session-mcp-popover";

type SessionMcpTriggerVariant = "bar" | "header" | "field";

type EditableSessionMcpControlProps = {
  mode: "editable";
  workspace: WorkspaceRef | null;
  runtimeKind: RuntimeKind | null;
  runtimeProfileId?: RuntimeProfileId | undefined;
  target: SessionMcpOptionsTarget | null;
  overrides: SessionMcpServerOverrides | undefined;
  onChangeOverrides: (next: SessionMcpServerOverrides | undefined) => void;
  disabled?: boolean;
  variant?: SessionMcpTriggerVariant;
  popoverSide?: "top" | "bottom";
  popoverAlign?: "start" | "end";
  onNavigateAway?: (() => void) | undefined;
  className?: string;
};

type ReadOnlySessionMcpControlProps = {
  mode: "readonly";
  workspace: WorkspaceRef | null;
  session: SessionRef;
  mcpNotices?: readonly SessionMcpNotice[] | undefined;
  variant?: SessionMcpTriggerVariant;
  popoverSide?: "top" | "bottom";
  popoverAlign?: "start" | "end";
  className?: string;
};

export type SessionMcpControlProps =
  | EditableSessionMcpControlProps
  | ReadOnlySessionMcpControlProps;

export function SessionMcpControl(props: SessionMcpControlProps): ReactElement | null {
  const supported = useSessionMcpCapability();
  if (!supported) return null;
  return props.mode === "editable" ? (
    <EditableSessionMcpControl {...props} />
  ) : (
    <ReadOnlySessionMcpControl {...props} />
  );
}

const BARE_ANSI_SGR_PATTERN = /\[(?:\d{1,3}(?:;\d{1,3})*)m/g;
const EXITED_WITH_CODE_SPLIT = /^(.+?exited with code \d+):\s+(.+)$/i;

const cleanMcpErrorText = (raw: string): string => {
  const stripped = readTerminalText(raw);
  const withoutBareAnsi = stripped.includes("[0m")
    ? stripped.replace(BARE_ANSI_SGR_PATTERN, "")
    : stripped;
  return withoutBareAnsi.replace(/[ \t]{2,}/g, " ").trim();
};

const splitMcpError = (cleaned: string) => {
  const newlineIndex = cleaned.indexOf("\n");
  if (newlineIndex >= 0) {
    const firstLine = cleaned.slice(0, newlineIndex).trim().replace(/:$/, "");
    const rest = cleaned.slice(newlineIndex + 1).trim();
    if (firstLine && rest) {
      return { summary: firstLine, details: rest };
    }
  }
  const exitMatch = EXITED_WITH_CODE_SPLIT.exec(cleaned);
  if (exitMatch?.[1] && exitMatch[2]) {
    return { summary: exitMatch[1].trim(), details: exitMatch[2].trim() };
  }
  return { summary: cleaned, details: null };
};

function McpServerErrorPanel({ error }: { error: string }): ReactElement {
  const { copied, copyToClipboard } = useCopyToClipboard();
  const cleaned = cleanMcpErrorText(error);
  const { summary, details } = splitMcpError(cleaned);

  return (
    <div
      data-testid="session-mcp-error-details"
      className="mt-1.5 overflow-hidden rounded-lg border border-destructive-border bg-destructive-surface text-destructive-surface-foreground"
    >
      <div className="flex items-start justify-between gap-2 px-2.5 py-2">
        <p className="min-w-0 break-words text-[11px] font-medium leading-snug">{summary}</p>
        <button
          type="button"
          onClick={() => void copyToClipboard(cleaned)}
          aria-label={copied ? "Error copied" : "Copy error details"}
          title={copied ? "Copied" : "Copy error details"}
          className="inline-flex size-5 shrink-0 items-center justify-center rounded text-destructive-muted transition-colors hover:bg-destructive-hover hover:text-destructive-surface-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {copied ? (
            <Check className="size-3 text-success-muted" aria-hidden="true" />
          ) : (
            <Copy className="size-3" aria-hidden="true" />
          )}
        </button>
      </div>
      {details ? (
        <pre className="max-h-36 overflow-auto border-t border-destructive-border/60 bg-background/50 px-2.5 py-2 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap break-words text-muted-foreground">
          {details}
        </pre>
      ) : null}
    </div>
  );
}

const editableInlineStatus = (
  overridden: boolean,
  connectionState: string | undefined,
): { label: string; className: string } | null => {
  if (connectionState === "failed") {
    return {
      label: SESSION_MCP_CONNECTION_STATE_LABEL.failed,
      className: "text-destructive-muted",
    };
  }
  if (connectionState === "needs_sign_in") {
    return {
      label: SESSION_MCP_CONNECTION_STATE_LABEL.needs_sign_in,
      className: "text-warning-muted",
    };
  }
  if (overridden) {
    return { label: "Modified", className: "text-muted-foreground" };
  }
  return null;
};

function EditableServerSummary({
  name,
  enabled,
  connectionState,
  status,
  hasError,
  errorExpanded,
}: {
  name: string;
  enabled: boolean;
  connectionState: AgentAssetMcpConnectionState | undefined;
  status: { label: string; className: string } | null;
  hasError: boolean;
  errorExpanded: boolean;
}): ReactElement {
  return (
    <>
      <div className="flex min-w-0 items-center gap-2.5">
        <McpStatusDot state={connectionState} active={enabled} />
        <span
          className={cn(
            "truncate text-[13px] font-medium leading-tight",
            enabled ? "text-foreground" : "text-muted-foreground",
          )}
          title={name}
        >
          {name}
        </span>
      </div>
      {status ? (
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1 text-[11px] font-medium",
            status.className,
          )}
        >
          <span>{status.label}</span>
          {hasError ? (
            <ChevronRight
              className={cn(
                "size-3 transition-transform duration-150",
                errorExpanded && "rotate-90",
              )}
              aria-hidden="true"
            />
          ) : null}
        </span>
      ) : null}
    </>
  );
}

function EditableServerLockedDetails({
  option,
  runtimeNote,
  onOpenAgentAssets,
}: {
  option: SessionMcpServerOption;
  runtimeNote: string | null | undefined;
  onOpenAgentAssets: () => void;
}): ReactElement | null {
  if (option.lockedReason === null) return null;
  const redundantReason =
    runtimeNote != null && runtimeNote.includes(option.lockedReason.replace(/\.$/, ""));
  if (redundantReason && option.settingsAction !== "agent_assets") return null;
  return (
    <div className="mt-1.5 space-y-1 pl-4 text-[11px] leading-snug text-muted-foreground">
      {!redundantReason ? <p>{option.lockedReason}</p> : null}
      {option.settingsAction === "agent_assets" ? (
        <button
          type="button"
          className="font-medium text-foreground underline underline-offset-2 hover:opacity-80"
          onClick={onOpenAgentAssets}
        >
          Open Agent assets
        </button>
      ) : null}
    </div>
  );
}

function EditableServerRow({
  option,
  runtimeNote,
  enabled,
  overridden,
  connection,
  disabled,
  onToggle,
  onOpenAgentAssets,
}: {
  option: SessionMcpServerOption;
  runtimeNote: string | null | undefined;
  enabled: boolean;
  overridden: boolean;
  connection: ReturnType<typeof useSessionMcpOptions>["connectionsByName"] extends ReadonlyMap<
    string,
    infer Value
  >
    ? Value | undefined
    : never;
  disabled: boolean;
  onToggle: (nextEnabled: boolean) => void;
  onOpenAgentAssets: () => void;
}): ReactElement {
  const [errorExpanded, setErrorExpanded] = useState(false);
  const status = editableInlineStatus(overridden, connection?.state);
  const errorText = connection?.error ?? null;
  const summary = (
    <EditableServerSummary
      name={option.name}
      enabled={enabled}
      connectionState={connection?.state}
      status={status}
      hasError={errorText !== null}
      errorExpanded={errorExpanded}
    />
  );

  return (
    <li className="rounded-lg px-2.5 py-2 transition-colors hover:bg-accent/50">
      <div className="flex items-center justify-between gap-2.5">
        {errorText ? (
          <button
            type="button"
            aria-expanded={errorExpanded}
            data-testid="session-mcp-error-toggle"
            onClick={() => setErrorExpanded((previous) => !previous)}
            className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {summary}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center justify-between gap-2">{summary}</div>
        )}
        <Switch
          aria-label={`Toggle MCP server ${option.name}`}
          checked={enabled}
          disabled={disabled || option.lockedReason !== null}
          onCheckedChange={onToggle}
          className="shrink-0"
        />
      </div>
      {errorText && errorExpanded ? <McpServerErrorPanel error={errorText} /> : null}
      <EditableServerLockedDetails
        option={option}
        runtimeNote={runtimeNote}
        onOpenAgentAssets={onOpenAgentAssets}
      />
    </li>
  );
}

const renderEditableMcpTrigger = ({
  variant,
  disabled,
  overrideCount,
  summary,
  onPrefetch,
  className,
}: {
  variant: SessionMcpTriggerVariant;
  disabled: boolean;
  overrideCount: number;
  summary: string | null;
  onPrefetch: () => void;
  className?: string | undefined;
}): ReactElement => {
  if (variant === "field") {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onPointerEnter={onPrefetch}
        onFocus={onPrefetch}
        data-testid="session-mcp-trigger"
        aria-label={overrideCount > 0 ? `MCP servers (${overrideCount} changed)` : "MCP servers"}
        className={cn("h-8 gap-2 rounded-lg px-2.5 text-xs font-medium", className)}
      >
        <Plug className="size-3.5 text-muted-foreground" aria-hidden="true" />
        {overrideCount > 0 ? (
          <span className="text-foreground tabular-nums">{overrideCount} changed</span>
        ) : (
          <span className="font-normal text-muted-foreground">Defaults</span>
        )}
        <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
      </Button>
    );
  }
  const isHeader = variant === "header";
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={disabled}
      onPointerEnter={onPrefetch}
      onFocus={onPrefetch}
      data-testid="session-mcp-trigger"
      aria-label={overrideCount > 0 ? `MCP servers (${overrideCount} overridden)` : "MCP servers"}
      className={cn(
        isHeader
          ? "h-7 gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground"
          : [
              COMPOSER_QUIET_CONTROL_CLASS_NAME,
              "h-8 gap-1.5 rounded-lg border-transparent bg-transparent px-2 text-xs font-medium hover:bg-muted/70 data-[state=open]:bg-muted/70 data-[state=open]:text-foreground",
            ],
        overrideCount > 0 && "text-foreground",
        className,
      )}
    >
      <Plug className="size-3.5 shrink-0" aria-hidden="true" />
      <span className={cn(isHeader && "@max-[640px]/session-header:hidden")}>MCP</span>
      {overrideCount > 0 ? (
        <span
          data-testid="session-mcp-override-count"
          className="text-muted-foreground tabular-nums"
        >
          ({summary ?? overrideCount})
        </span>
      ) : null}
      {!isHeader ? (
        <ChevronsUpDown className="size-3 shrink-0 opacity-50" aria-hidden="true" />
      ) : null}
    </Button>
  );
};

function EditableSessionMcpControl({
  workspace,
  runtimeKind,
  runtimeProfileId,
  target,
  overrides,
  onChangeOverrides,
  disabled = false,
  variant = "bar",
  popoverSide = "top",
  popoverAlign = "end",
  onNavigateAway,
  className,
}: EditableSessionMcpControlProps): ReactElement {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [prefetched, setPrefetched] = useState(false);
  const { optionsQuery, connectionsByName } = useSessionMcpOptions({
    workspace,
    runtimeKind,
    runtimeProfileId,
    target,
    enabled: true,
    loadConnections: open || prefetched,
  });

  const compacted = compactSessionMcpOverrides(overrides);
  const overrideCount = countSessionMcpOverrides(compacted);
  const servers = optionsQuery.data?.servers ?? [];
  const enabledCount = servers.reduce(
    (count, option) => count + (effectiveSessionMcpEnabled(compacted, option) ? 1 : 0),
    0,
  );
  const summary = servers.length > 0 ? `${enabledCount}/${servers.length}` : null;

  const handleOpenAgentAssets = (): void => {
    setOpen(false);
    onNavigateAway?.();
    void navigate(AGENT_ASSETS_PATH);
  };

  return (
    <SessionMcpPopoverShell
      open={open}
      onOpenChange={setOpen}
      popoverSide={popoverSide}
      popoverAlign={popoverAlign}
      summary={summary}
      trigger={renderEditableMcpTrigger({
        variant,
        disabled: disabled || runtimeKind === null,
        overrideCount,
        summary,
        onPrefetch: () => setPrefetched(true),
        className,
      })}
      note={optionsQuery.data?.note}
      headerAction={
        overrideCount > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            className="h-6 gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
            onClick={() => onChangeOverrides(undefined)}
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            Reset
          </Button>
        ) : null
      }
    >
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
              overridden={option.lockedReason === null && compacted?.[option.name] !== undefined}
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
    </SessionMcpPopoverShell>
  );
}

function LiveServerRow({ server }: { server: SessionLiveMcpServer }): ReactElement {
  const [errorExpanded, setErrorExpanded] = useState(false);
  const effectiveState = server.hiddenForSession ? "disabled" : server.state;
  const muted = effectiveState === "disabled";
  const errorText = server.error && !server.hiddenForSession ? server.error : null;

  const rowContent = (
    <>
      <div className="flex min-w-0 items-center gap-2.5">
        <McpStatusDot state={effectiveState} />
        <span
          className={cn(
            "truncate text-[13px] font-medium leading-tight",
            muted ? "text-muted-foreground" : "text-foreground",
          )}
          title={server.name}
        >
          {server.name}
        </span>
      </div>
      <span className="inline-flex shrink-0 items-center gap-1">
        <McpStatusText state={effectiveState} />
        {errorText ? (
          <ChevronRight
            className={cn(
              "size-3 text-destructive-muted transition-transform duration-150",
              errorExpanded && "rotate-90",
            )}
            aria-hidden="true"
          />
        ) : null}
      </span>
    </>
  );

  if (errorText) {
    return (
      <li>
        <button
          type="button"
          aria-expanded={errorExpanded}
          data-testid="session-mcp-error-toggle"
          onClick={() => setErrorExpanded((previous) => !previous)}
          className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-accent/55 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60"
        >
          {rowContent}
        </button>
        {errorExpanded ? (
          <div className="px-2.5 pb-1.5">
            <McpServerErrorPanel error={errorText} />
          </div>
        ) : null}
      </li>
    );
  }

  return (
    <li className="rounded-lg px-2.5 py-2 transition-colors hover:bg-accent/40">
      <div className="flex items-center justify-between gap-3">{rowContent}</div>
    </li>
  );
}

function ReadOnlySessionMcpBody({
  supportsMcpStatus,
  liveQuery,
  staticQuery,
}: Pick<
  ReturnType<typeof useReadOnlySessionMcp>,
  "supportsMcpStatus" | "liveQuery" | "staticQuery"
>): ReactElement {
  if (supportsMcpStatus) {
    const liveData = liveQuery.data;
    return (
      <SessionMcpQueryState
        isPending={liveQuery.isPending}
        isError={liveQuery.isError}
        error={liveQuery.error}
        onRetry={() => {
          void liveQuery.refetch();
        }}
        loadingLabel="Reading live MCP servers…"
        isEmpty={liveData?.availability === "live" && liveData.servers.length === 0}
        emptyLabel="No user MCP servers reported by this session."
      >
        {liveData?.availability === "not_live" ? (
          <p className="px-2 py-2.5 text-xs leading-relaxed text-muted-foreground">
            Live MCP status is unavailable while this session is inactive.
          </p>
        ) : (
          <ul className="space-y-0.5">
            {(liveData?.servers ?? []).map((server) => (
              <LiveServerRow key={server.name} server={server} />
            ))}
          </ul>
        )}
      </SessionMcpQueryState>
    );
  }
  const staticServers = staticQuery.data?.servers ?? [];
  return (
    <SessionMcpQueryState
      isPending={staticQuery.isPending}
      isError={staticQuery.isError}
      error={staticQuery.error}
      onRetry={() => {
        void staticQuery.refetch();
      }}
      loadingLabel="Loading MCP servers…"
      isEmpty={staticServers.length === 0}
      emptyLabel="No MCP servers configured for this runtime."
    >
      <ul className="space-y-0.5">
        {staticServers.map((option) => (
          <li
            key={option.name}
            className="rounded-lg px-2.5 py-2 transition-colors hover:bg-accent/40"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <McpStatusDot active={option.defaultEnabled} />
                <span
                  className={cn(
                    "truncate text-[13px] font-medium leading-tight",
                    option.defaultEnabled ? "text-foreground" : "text-muted-foreground",
                  )}
                  title={option.name}
                >
                  {option.name}
                </span>
              </div>
              <span
                className={cn(
                  "shrink-0 text-[11px] font-medium",
                  option.defaultEnabled ? "text-success-muted" : "text-muted-foreground",
                )}
              >
                {option.defaultEnabled ? "Enabled" : "Disabled"}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </SessionMcpQueryState>
  );
}

const resolveReadOnlySummary = ({
  supportsMcpStatus,
  liveData,
  staticData,
}: {
  supportsMcpStatus: boolean;
  liveData: ReturnType<typeof useReadOnlySessionMcp>["liveQuery"]["data"];
  staticData: ReturnType<typeof useReadOnlySessionMcp>["staticQuery"]["data"];
}): string | null => {
  if (supportsMcpStatus) {
    if (liveData?.availability !== "live" || liveData.servers.length === 0) return null;
    const activeCount = liveData.servers.filter(
      (server) => !server.hiddenForSession && server.state !== "disabled",
    ).length;
    return `${activeCount}/${liveData.servers.length}`;
  }
  const servers = staticData?.servers ?? [];
  if (servers.length === 0) return null;
  const activeCount = servers.filter((option) => option.defaultEnabled).length;
  return `${activeCount}/${servers.length}`;
};

function SessionMcpNoticesBanner({
  notices,
}: {
  notices: readonly SessionMcpNotice[];
}): ReactElement | null {
  if (notices.length === 0) return null;
  return (
    <div
      data-testid="session-mcp-notices"
      className="mx-1.5 mb-1.5 space-y-1 rounded-lg border border-warning-border bg-warning-surface px-2.5 py-2 text-[11px] leading-snug text-warning-surface-foreground"
    >
      {notices.map((notice) => (
        <p key={`${notice.serverName}:${notice.reason}`}>
          <span className="font-medium">{notice.serverName}</span>: <span>{notice.reason}</span>
        </p>
      ))}
    </div>
  );
}

/** Inline MCP servers section embedded inside the T3Code-style Session Details overlay. */
export function SessionMcpInlineSection({
  mcp,
  open,
  onNavigateAway,
}: {
  mcp: SessionMcpControlProps;
  open: boolean;
  onNavigateAway?: (() => void) | undefined;
}): ReactElement | null {
  const supported = useSessionMcpCapability();
  if (!supported) return null;
  return mcp.mode === "editable" ? (
    <EditableSessionMcpInlineSection {...mcp} open={open} onNavigateAway={onNavigateAway} />
  ) : (
    <ReadOnlySessionMcpInlineSection {...mcp} open={open} onNavigateAway={onNavigateAway} />
  );
}

function InlineMcpSectionHeader({
  summary,
  hasNotices = false,
  expanded,
  onToggleExpanded,
  action,
}: {
  summary: string | null;
  hasNotices?: boolean;
  expanded: boolean;
  onToggleExpanded: () => void;
  action: ReactElement;
}): ReactElement {
  return (
    <div className={cn("flex items-center justify-between gap-2 px-1.5", expanded && "pb-1")}>
      <button
        type="button"
        aria-expanded={expanded}
        data-testid="session-mcp-section-toggle"
        onClick={onToggleExpanded}
        className="group flex h-7 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors hover:bg-accent/55 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60"
      >
        <ChevronDown
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground/80 transition-transform duration-150 ease-out group-hover:text-foreground",
            !expanded && "-rotate-90",
          )}
          aria-hidden="true"
        />
        <span className="text-[11px] font-semibold uppercase leading-none tracking-[0.05em] text-muted-foreground/90 group-hover:text-foreground">
          MCP servers
        </span>
        {summary ? (
          <span className="font-mono text-[11px] font-medium leading-none tabular-nums text-muted-foreground/75">
            {summary}
          </span>
        ) : null}
        {hasNotices && !expanded ? (
          <span
            className="size-1.5 shrink-0 rounded-full bg-warning-accent"
            aria-label="MCP notices"
          />
        ) : null}
      </button>
      {action}
    </div>
  );
}

function EditableSessionMcpInlineSection({
  workspace,
  runtimeKind,
  runtimeProfileId,
  target,
  overrides,
  onChangeOverrides,
  disabled = false,
  open,
  onNavigateAway,
}: EditableSessionMcpControlProps & {
  open: boolean;
  onNavigateAway?: (() => void) | undefined;
}): ReactElement {
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(false);
  const { optionsQuery, connectionsByName } = useSessionMcpOptions({
    workspace,
    runtimeKind,
    runtimeProfileId,
    target,
    enabled: true,
    loadConnections: open,
  });
  const compacted = compactSessionMcpOverrides(overrides);
  const overrideCount = countSessionMcpOverrides(compacted);
  const servers = optionsQuery.data?.servers ?? [];
  const enabledCount = servers.reduce(
    (count, option) => count + (effectiveSessionMcpEnabled(compacted, option) ? 1 : 0),
    0,
  );
  const summary = servers.length > 0 ? `${enabledCount}/${servers.length}` : null;

  const handleOpenAgentAssets = (): void => {
    onNavigateAway?.();
    void navigate(AGENT_ASSETS_PATH);
  };

  return (
    <div className="py-1.5">
      <InlineMcpSectionHeader
        summary={summary}
        expanded={expanded}
        onToggleExpanded={() => setExpanded((previous) => !previous)}
        action={
          overrideCount > 0 ? (
            <button
              type="button"
              disabled={disabled}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium leading-none text-muted-foreground transition-colors hover:bg-accent/55 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50"
              onClick={() => onChangeOverrides(undefined)}
            >
              <RotateCcw className="size-3" aria-hidden="true" />
              <span>Reset</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleOpenAgentAssets}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium leading-none text-muted-foreground transition-colors hover:bg-accent/55 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60"
            >
              <span>Manage</span>
              <ArrowUpRight className="size-3 opacity-75" aria-hidden="true" />
            </button>
          )
        }
      />
      {expanded ? (
        <>
          {optionsQuery.data?.note ? (
            <p className="px-4 pb-1.5 text-[11px] leading-relaxed text-muted-foreground">
              {optionsQuery.data.note}
            </p>
          ) : null}
          <div className="max-h-52 overflow-y-auto px-1.5">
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
        </>
      ) : null}
    </div>
  );
}

function ReadOnlySessionMcpInlineSection({
  workspace,
  session,
  mcpNotices,
  open,
  onNavigateAway,
}: ReadOnlySessionMcpControlProps & {
  open: boolean;
  onNavigateAway?: (() => void) | undefined;
}): ReactElement {
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(false);
  const { supportsMcpStatus, liveQuery, staticQuery } = useReadOnlySessionMcp({
    workspace,
    session,
    enabled: open,
  });
  const notices = mcpNotices ?? [];
  const summary = resolveReadOnlySummary({
    supportsMcpStatus,
    liveData: liveQuery.data,
    staticData: staticQuery.data,
  });
  const handleOpenAgentAssets = (): void => {
    onNavigateAway?.();
    void navigate(AGENT_ASSETS_PATH);
  };

  return (
    <div className="py-1.5">
      <InlineMcpSectionHeader
        summary={summary}
        hasNotices={notices.length > 0}
        expanded={expanded}
        onToggleExpanded={() => setExpanded((previous) => !previous)}
        action={
          <button
            type="button"
            onClick={handleOpenAgentAssets}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium leading-none text-muted-foreground transition-colors hover:bg-accent/55 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60"
          >
            <span>Manage</span>
            <ArrowUpRight className="size-3 opacity-75" aria-hidden="true" />
          </button>
        }
      />
      {expanded ? (
        <>
          <SessionMcpNoticesBanner notices={notices} />
          <div className="max-h-72 overflow-y-auto px-1.5">
            <ReadOnlySessionMcpBody
              supportsMcpStatus={supportsMcpStatus}
              liveQuery={liveQuery}
              staticQuery={staticQuery}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}

const renderReadOnlyMcpTrigger = ({
  variant,
  ariaLabel,
  hasNotices,
  onPrefetch,
  className,
}: {
  variant: SessionMcpTriggerVariant;
  ariaLabel: string;
  hasNotices: boolean;
  onPrefetch: () => void;
  className?: string | undefined;
}): ReactElement => {
  const isHeader = variant === "header";
  return (
    <Button
      type="button"
      variant={variant === "field" ? "outline" : "ghost"}
      size="sm"
      onPointerEnter={onPrefetch}
      onFocus={onPrefetch}
      data-testid="session-mcp-trigger"
      aria-label={ariaLabel}
      className={cn(
        isHeader &&
          "h-7 gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground",
        variant === "bar" && [
          COMPOSER_QUIET_CONTROL_CLASS_NAME,
          "h-8 gap-1.5 rounded-lg border-transparent bg-transparent px-2 text-xs font-medium hover:bg-muted/70 data-[state=open]:bg-muted/70",
        ],
        variant === "field" && "h-8 gap-2 rounded-lg px-2.5 text-xs font-medium",
        className,
      )}
    >
      <Plug className="size-3.5 shrink-0" aria-hidden="true" />
      <span className={cn(isHeader && "@max-[640px]/session-header:hidden")}>MCP</span>
      {hasNotices ? (
        <AlertCircle
          className="size-3 text-warning-muted"
          aria-hidden="true"
          data-testid="session-mcp-notice-indicator"
        />
      ) : null}
    </Button>
  );
};

function ReadOnlySessionMcpControl({
  workspace,
  session,
  mcpNotices,
  variant = "header",
  popoverSide = "bottom",
  popoverAlign = "end",
  className,
}: ReadOnlySessionMcpControlProps): ReactElement {
  const [open, setOpen] = useState(false);
  const { supportsMcpStatus, liveQuery, staticQuery, prefetch } = useReadOnlySessionMcp({
    workspace,
    session,
    enabled: open,
  });

  const notices = mcpNotices ?? [];
  const ariaLabel =
    notices.length > 0
      ? `MCP servers (${notices.length} ${notices.length === 1 ? "notice" : "notices"})`
      : "MCP servers (read-only)";
  const summary = resolveReadOnlySummary({
    supportsMcpStatus,
    liveData: liveQuery.data,
    staticData: staticQuery.data,
  });

  return (
    <SessionMcpPopoverShell
      open={open}
      onOpenChange={setOpen}
      popoverSide={popoverSide}
      popoverAlign={popoverAlign}
      summary={summary}
      trigger={renderReadOnlyMcpTrigger({
        variant,
        ariaLabel,
        hasNotices: notices.length > 0,
        onPrefetch: prefetch,
        className,
      })}
      banner={
        notices.length > 0 ? (
          <div className="pt-1.5">
            <SessionMcpNoticesBanner notices={notices} />
          </div>
        ) : null
      }
    >
      <ReadOnlySessionMcpBody
        supportsMcpStatus={supportsMcpStatus}
        liveQuery={liveQuery}
        staticQuery={staticQuery}
      />
    </SessionMcpPopoverShell>
  );
}
