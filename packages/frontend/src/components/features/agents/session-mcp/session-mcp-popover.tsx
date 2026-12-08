import type { AgentAssetMcpConnectionState } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { SESSION_MCP_CONNECTION_STATE_LABEL } from "@openducktor/frontend-core/session-mcp/session-mcp-overrides";
import { Plug, RefreshCw } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { PopoverContent } from "@/components/ui/popover-content";
import { Popover } from "@/components/ui/popover-root";
import { PopoverTrigger } from "@/components/ui/popover-trigger";
import { cn } from "@/lib/utils";

const STATUS_DOT_CLASS = {
  connected: "bg-emerald-500 ring-[3px] ring-emerald-500/15",
  connecting: "bg-amber-500 ring-[3px] ring-amber-500/15 motion-safe:animate-pulse",
  disabled: "bg-muted-foreground/35",
  failed: "bg-destructive ring-[3px] ring-destructive/15",
  needs_sign_in: "bg-amber-500 ring-[3px] ring-amber-500/15",
  not_started: "bg-muted-foreground/35",
} as const satisfies Record<AgentAssetMcpConnectionState, string>;

const STATUS_TEXT_CLASS = {
  connected: "text-emerald-600 dark:text-emerald-400",
  connecting: "text-muted-foreground",
  disabled: "text-muted-foreground",
  failed: "text-destructive",
  needs_sign_in: "text-amber-600 dark:text-amber-400",
  not_started: "text-muted-foreground",
} as const satisfies Record<AgentAssetMcpConnectionState, string>;

export function McpStatusDot({
  state,
  active,
}: {
  state?: AgentAssetMcpConnectionState | undefined;
  active?: boolean | undefined;
}): ReactElement {
  const dotClass =
    state !== undefined
      ? STATUS_DOT_CLASS[state]
      : active
        ? "bg-emerald-500/85"
        : "bg-muted-foreground/35";
  const label =
    state !== undefined
      ? SESSION_MCP_CONNECTION_STATE_LABEL[state]
      : active
        ? "Enabled"
        : "Disabled";
  return (
    <span
      aria-hidden="true"
      title={label}
      className={cn("size-1.5 shrink-0 rounded-full transition-colors", dotClass)}
    />
  );
}

export function McpStatusText({ state }: { state: AgentAssetMcpConnectionState }): ReactElement {
  return (
    <span className={cn("shrink-0 text-[11px] font-medium", STATUS_TEXT_CLASS[state])}>
      {SESSION_MCP_CONNECTION_STATE_LABEL[state]}
    </span>
  );
}

export function SessionMcpQueryState({
  isPending,
  isError,
  error,
  onRetry,
  loadingLabel,
  isEmpty,
  emptyLabel,
  children,
}: {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
  loadingLabel: string;
  isEmpty: boolean;
  emptyLabel: string;
  children: ReactNode;
}): ReactElement {
  if (isPending) {
    return (
      <div role="status" aria-label={loadingLabel} className="space-y-1 px-1 py-1">
        <div className="flex items-center justify-between rounded-lg px-2 py-2">
          <div className="flex items-center gap-2.5">
            <span className="size-1.5 rounded-full bg-muted-foreground/25" />
            <span className="h-3.5 w-24 animate-pulse rounded bg-muted" />
          </div>
          <span className="h-3.5 w-12 animate-pulse rounded bg-muted" />
        </div>
        <div className="flex items-center justify-between rounded-lg px-2 py-2">
          <div className="flex items-center gap-2.5">
            <span className="size-1.5 rounded-full bg-muted-foreground/25" />
            <span className="h-3.5 w-20 animate-pulse rounded bg-muted" />
          </div>
          <span className="h-3.5 w-10 animate-pulse rounded bg-muted" />
        </div>
      </div>
    );
  }
  if (isError) {
    return (
      <div className="space-y-2 px-2 py-2">
        <p role="alert" className="text-xs leading-relaxed text-destructive">
          {errorMessage(error)}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1.5 text-xs"
          onClick={onRetry}
        >
          <RefreshCw className="size-3" aria-hidden="true" />
          Retry
        </Button>
      </div>
    );
  }
  if (isEmpty) {
    return <p className="px-2 py-3 text-xs text-muted-foreground">{emptyLabel}</p>;
  }
  return <>{children}</>;
}

export function SessionMcpPopoverShell({
  open,
  onOpenChange,
  popoverSide = "bottom",
  popoverAlign = "end",
  trigger,
  summary,
  headerAction,
  banner,
  note,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  popoverSide?: "top" | "bottom";
  popoverAlign?: "start" | "end";
  trigger: ReactElement;
  summary?: string | null | undefined;
  headerAction?: ReactNode;
  banner?: ReactNode;
  note?: string | null | undefined;
  children: ReactNode;
}): ReactElement {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align={popoverAlign}
        side={popoverSide}
        sideOffset={6}
        data-testid="session-mcp-popover"
        className="w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border bg-popover p-0 shadow-lg"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <Plug className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="text-xs font-semibold tracking-tight text-foreground">
              MCP servers
            </span>
            {summary ? (
              <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
                {summary}
              </span>
            ) : null}
          </div>
          {headerAction}
        </div>
        {banner}
        {note ? (
          <p className="border-b border-border/70 bg-muted/35 px-3.5 py-2 text-[11px] leading-relaxed text-muted-foreground">
            {note}
          </p>
        ) : null}
        <div className="max-h-72 overflow-y-auto p-1.5">{children}</div>
      </PopoverContent>
    </Popover>
  );
}
