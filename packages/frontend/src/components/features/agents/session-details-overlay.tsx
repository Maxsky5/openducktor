import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  type RuntimeKind,
  type SessionMcpOptionsTarget,
} from "@openducktor/contracts";
import type { SessionRef } from "@openducktor/core";
import { useSessionMcpCapability } from "@openducktor/frontend-core/session-mcp/session-mcp-capabilities";
import {
  sessionLiveMcpServersQueryOptions,
  sessionMcpOptionsQueryOptions,
} from "@openducktor/frontend-core/session-mcp/session-mcp-queries";
import {
  buildContextUsagePresentation,
  type ContextUsageSeverity,
} from "@openducktor/frontend-core/sessions/composer/context-usage/context-usage-presentation";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  Bot,
  Check,
  ChevronRight,
  Copy,
  FileDiff,
  Folder,
  FolderGit2,
  GitBranch,
  Hash,
} from "lucide-react";
import { type ReactElement, useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { PopoverContent } from "@/components/ui/popover-content";
import { Popover } from "@/components/ui/popover-root";
import { PopoverTrigger } from "@/components/ui/popover-trigger";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { cn } from "@/lib/utils";
import type { SessionDetailsGitSummary, SessionDetailsSubagentItem } from "./session-details-data";
import {
  type SessionMcpControlProps,
  SessionMcpInlineSection,
} from "./session-mcp/session-mcp-control";

type SessionDetailsContextUsage = {
  readonly totalTokens: number;
  readonly contextWindow?: number | undefined;
  readonly outputLimit?: number | undefined;
};

export type SessionDetailsOverlayProps = {
  readonly roleLabel?: string | null | undefined;
  readonly roleKindLabel?: string | null | undefined;
  readonly workingDirectory?: string | null | undefined;
  readonly isWorktree?: boolean | undefined;
  readonly branchName?: string | null | undefined;
  readonly gitSummary?: SessionDetailsGitSummary | null | undefined;
  readonly onOpenDiffs?: (() => void) | undefined;
  readonly subagents?: readonly SessionDetailsSubagentItem[] | undefined;
  readonly externalSessionId?: string | null | undefined;
  readonly contextUsage?: SessionDetailsContextUsage | null | undefined;
  readonly mcp?: SessionMcpControlProps | null | undefined;
  readonly className?: string | undefined;
};

const MAX_VISIBLE_SUBAGENTS = 3;

const CONTEXT_SEVERITY_STYLES = {
  normal: {
    bar: "bg-success-accent",
    percent: "text-foreground",
  },
  warning: {
    bar: "bg-warning-accent",
    percent: "text-warning-muted",
  },
  critical: {
    bar: "bg-destructive-accent",
    percent: "text-destructive-muted",
  },
} as const satisfies Record<ContextUsageSeverity, { bar: string; percent: string }>;

const SUBAGENT_STATUS_META = {
  running: {
    dot: "bg-success-accent ring-[3px] ring-success-ring/20 motion-safe:animate-pulse",
    label: "Running",
    textClass: "text-success-muted",
  },
  completed: {
    dot: "bg-success-accent/75",
    label: "Done",
    textClass: "text-muted-foreground",
  },
  error: {
    dot: "bg-destructive-accent ring-[3px] ring-destructive/15",
    label: "Failed",
    textClass: "text-destructive-muted",
  },
} as const;

const formatCompactTokens = (value: number): string => {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(value);
};

const normalizeDisplayPath = (directory: string): string =>
  directory.replace(/\/+$/, "") || directory;

const formatFileCount = (count: number): string => (count === 1 ? "1 file" : `${count} files`);

const prefetchSessionMcp = (
  queryClient: ReturnType<typeof useQueryClient>,
  mcp: SessionMcpControlProps | null | undefined,
  supported: boolean,
): void => {
  if (!mcp || !supported) return;
  if (mcp.mode === "readonly") {
    const session: SessionRef = mcp.session;
    const supportsLive =
      RUNTIME_DESCRIPTORS_BY_KIND[session.runtimeKind].capabilities.optionalSurfaces
        .supportsMcpStatus;
    if (supportsLive) {
      void queryClient.prefetchQuery(sessionLiveMcpServersQueryOptions(session));
    } else {
      void queryClient.prefetchQuery(
        sessionMcpOptionsQueryOptions({
          runnerId: session.runnerId,
          workspaceId: session.workspaceId,
          runtimeKind: session.runtimeKind,
          runtimeProfileId: session.runtimeProfileId,
          target: { workingDirectory: session.workingDirectory },
        }),
      );
    }
    return;
  }
  const workspace: WorkspaceCheckoutRef | null = mcp.workspace;
  const runtimeKind: RuntimeKind | null = mcp.runtimeKind;
  const target: SessionMcpOptionsTarget | null = mcp.target;
  if (workspace && runtimeKind && target) {
    void queryClient.prefetchQuery(
      sessionMcpOptionsQueryOptions({
        runnerId: workspace.runnerId,
        workspaceId: workspace.workspaceId,
        runtimeKind,
        runtimeProfileId: mcp.runtimeProfileId,
        target,
      }),
    );
  }
};

function CopyActionStatus({ copied }: { copied: boolean }): ReactElement {
  return (
    <span className="inline-flex h-4 shrink-0 items-center gap-1 text-[11px] leading-none text-muted-foreground">
      {copied ? (
        <>
          <Check className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          <span className="font-medium text-emerald-600 dark:text-emerald-400">Copied</span>
        </>
      ) : (
        <Copy
          className="size-3.5 opacity-45 transition-opacity group-hover:opacity-100"
          aria-hidden="true"
        />
      )}
    </span>
  );
}

function CopyableDetailRow({
  icon,
  label,
  title,
  copyValue,
  copyLabel,
  mono = false,
  truncateStart = false,
}: {
  icon: ReactElement;
  label: string;
  title: string;
  copyValue: string;
  copyLabel: string;
  mono?: boolean;
  truncateStart?: boolean;
}): ReactElement {
  const { copied, copyToClipboard } = useCopyToClipboard();
  return (
    <button
      type="button"
      title={title}
      aria-label={copyLabel}
      onClick={() => void copyToClipboard(copyValue)}
      className="group flex h-8 w-full items-center justify-between gap-2.5 rounded-lg px-2.5 text-left transition-[background-color,transform] duration-150 ease-out hover:bg-accent/55 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 active:scale-[0.985]"
    >
      <span className="flex min-w-0 flex-1 items-center gap-2.5">
        <span className="shrink-0 text-muted-foreground">{icon}</span>
        <span
          dir={truncateStart ? "rtl" : undefined}
          className={cn(
            "min-w-0 truncate text-left leading-none",
            mono
              ? "font-mono text-[11.5px] text-muted-foreground"
              : truncateStart
                ? "font-mono text-[12px] font-medium text-foreground"
                : "text-[12.5px] font-medium text-foreground",
          )}
        >
          {truncateStart ? <bdi dir="ltr">{label}</bdi> : label}
        </span>
      </span>
      <CopyActionStatus copied={copied} />
    </button>
  );
}

function BranchSyncBadge({
  ahead,
  behind,
}: {
  ahead: number;
  behind: number;
}): ReactElement | null {
  if (ahead <= 0 && behind <= 0) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] leading-none tabular-nums">
      {ahead > 0 ? (
        <span className="inline-flex items-center text-success-muted" title={`${ahead} ahead`}>
          <ArrowUp className="size-3" aria-hidden="true" />
          {ahead}
        </span>
      ) : null}
      {behind > 0 ? (
        <span
          className="inline-flex items-center text-destructive-muted"
          title={`${behind} behind`}
        >
          <ArrowDown className="size-3" aria-hidden="true" />
          {behind}
        </span>
      ) : null}
    </span>
  );
}

function BranchSyncRow({
  branch,
  targetBranch,
  ahead,
  behind,
}: {
  branch: string;
  targetBranch: string | null;
  ahead: number;
  behind: number;
}): ReactElement {
  const { copied, copyToClipboard } = useCopyToClipboard();
  const showTarget = targetBranch !== null && targetBranch !== branch;
  const showMetaRow = showTarget || ahead > 0 || behind > 0;

  return (
    <button
      type="button"
      data-testid="session-details-branch"
      title={`Copy branch name: ${branch}`}
      aria-label="Copy branch name"
      onClick={() => void copyToClipboard(branch)}
      className={cn(
        "group flex w-full flex-col justify-center rounded-lg px-2.5 text-left transition-[background-color,transform] duration-150 ease-out hover:bg-accent/55 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 active:scale-[0.985]",
        showMetaRow ? "gap-1 py-1.5" : "h-8",
      )}
    >
      <span className="flex w-full min-w-0 items-center justify-between gap-2.5">
        <span className="flex min-w-0 flex-1 items-center gap-2.5">
          <GitBranch className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 truncate font-mono text-[12px] font-medium leading-tight text-foreground">
            {branch}
          </span>
        </span>
        <CopyActionStatus copied={copied} />
      </span>
      {showMetaRow ? (
        <span className="flex w-full min-w-0 items-center justify-between gap-2 pl-6">
          {showTarget ? (
            <span
              className="min-w-0 truncate font-mono text-[11px] leading-tight text-muted-foreground/80"
              title={`Comparing against ${targetBranch}`}
            >
              → {targetBranch}
            </span>
          ) : (
            <span />
          )}
          <BranchSyncBadge ahead={ahead} behind={behind} />
        </span>
      ) : null}
    </button>
  );
}

function GitDiffStatsBadges({
  gitSummary,
}: {
  gitSummary: SessionDetailsGitSummary;
}): ReactElement {
  const hasLineCounts = gitSummary.additions > 0 || gitSummary.deletions > 0;
  if (!hasLineCounts && gitSummary.fileCount === 0) {
    return (
      <span className="text-[11px] font-medium leading-none text-muted-foreground">No changes</span>
    );
  }
  return (
    <>
      {hasLineCounts ? (
        <span className="inline-flex items-center gap-1.5 font-mono text-xs leading-none whitespace-nowrap tabular-nums">
          {gitSummary.additions > 0 ? (
            <span className="text-success-muted">+{gitSummary.additions}</span>
          ) : null}
          {gitSummary.deletions > 0 ? (
            <span className="text-destructive-muted">-{gitSummary.deletions}</span>
          ) : null}
        </span>
      ) : null}
      {gitSummary.fileCount > 0 ? (
        <span className="text-[11px] font-medium leading-none tabular-nums text-muted-foreground">
          {formatFileCount(gitSummary.fileCount)}
        </span>
      ) : null}
    </>
  );
}

function GitChangesRow({
  gitSummary,
  onOpenDiffs,
}: {
  gitSummary: SessionDetailsGitSummary;
  onOpenDiffs?: (() => void) | undefined;
}): ReactElement {
  const label = gitSummary.scopeLabel === "uncommitted" ? "Uncommitted" : "Changes";
  const content = (
    <>
      <span className="flex min-w-0 items-center gap-2.5">
        <FileDiff className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="truncate text-[12.5px] font-medium leading-none text-foreground">
          {label}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <GitDiffStatsBadges gitSummary={gitSummary} />
        {onOpenDiffs ? (
          <ChevronRight
            className="size-3.5 text-muted-foreground/60 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-foreground"
            aria-hidden="true"
          />
        ) : null}
      </span>
    </>
  );

  if (onOpenDiffs) {
    return (
      <button
        type="button"
        data-testid="session-details-changes"
        onClick={onOpenDiffs}
        className="group flex h-8 w-full items-center justify-between gap-2.5 rounded-lg px-2.5 text-left transition-[background-color,transform] duration-150 ease-out hover:bg-accent/55 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 active:scale-[0.985]"
      >
        {content}
      </button>
    );
  }

  return (
    <div
      data-testid="session-details-changes"
      className="flex h-8 items-center justify-between gap-2.5 px-2.5"
    >
      {content}
    </div>
  );
}

function RoleDetailRow({
  roleLabel,
  roleKindLabel,
}: {
  roleLabel: string;
  roleKindLabel: string;
}): ReactElement {
  return (
    <div
      data-testid="session-details-role"
      className="flex h-8 items-center justify-between gap-2.5 px-2.5"
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <span
          role="img"
          aria-label={roleKindLabel}
          className="inline-flex shrink-0 items-center text-muted-foreground"
        >
          <Bot className="size-3.5" aria-hidden="true" />
        </span>
        <span
          className="truncate text-[12.5px] font-medium leading-none text-foreground"
          title={roleLabel}
        >
          {roleLabel}
        </span>
      </span>
      <span className="shrink-0 text-[11px] leading-none text-muted-foreground/80">
        {roleKindLabel}
      </span>
    </div>
  );
}

const buildWorkspaceGitRows = ({
  workingDirectory,
  isWorktree,
  branchName,
  gitSummary,
  roleLabel,
  roleKindLabel,
  externalSessionId,
  onOpenDiffs,
}: {
  workingDirectory?: string | null | undefined;
  isWorktree?: boolean | undefined;
  branchName?: string | null | undefined;
  gitSummary?: SessionDetailsGitSummary | null | undefined;
  roleLabel?: string | null | undefined;
  roleKindLabel?: string | null | undefined;
  externalSessionId?: string | null | undefined;
  onOpenDiffs?: (() => void) | undefined;
}): ReactElement[] => {
  const rows: ReactElement[] = [];
  if (workingDirectory) {
    rows.push(
      <CopyableDetailRow
        key="directory"
        icon={
          isWorktree ? (
            <FolderGit2 className="size-3.5" aria-hidden="true" />
          ) : (
            <Folder className="size-3.5" aria-hidden="true" />
          )
        }
        label={normalizeDisplayPath(workingDirectory)}
        title={isWorktree ? `Worktree: ${workingDirectory}` : workingDirectory}
        copyValue={workingDirectory}
        copyLabel="Copy session working directory"
        truncateStart
      />,
    );
  }
  const resolvedBranch = gitSummary?.branch ?? branchName ?? null;
  if (resolvedBranch) {
    rows.push(
      <BranchSyncRow
        key="branch"
        branch={resolvedBranch}
        targetBranch={gitSummary?.targetBranch ?? null}
        ahead={gitSummary?.ahead ?? 0}
        behind={gitSummary?.behind ?? 0}
      />,
    );
  }
  if (gitSummary?.hasDiffStats) {
    rows.push(<GitChangesRow key="changes" gitSummary={gitSummary} onOpenDiffs={onOpenDiffs} />);
  }
  if (roleLabel && roleKindLabel) {
    rows.push(<RoleDetailRow key="role" roleLabel={roleLabel} roleKindLabel={roleKindLabel} />);
  }
  if (externalSessionId) {
    rows.push(
      <CopyableDetailRow
        key="session-id"
        icon={<Hash className="size-3.5" aria-hidden="true" />}
        label={externalSessionId}
        title={`Copy session ID: ${externalSessionId}`}
        copyValue={externalSessionId}
        copyLabel="Copy external session ID"
        mono
      />,
    );
  }
  return rows;
};

function WorkspaceGitSection(
  props: Parameters<typeof buildWorkspaceGitRows>[0],
): ReactElement | null {
  const rows = buildWorkspaceGitRows(props);
  if (rows.length === 0) return null;
  return <div className="space-y-0.5 p-1.5">{rows}</div>;
}

function SubagentsSection({
  subagents,
}: {
  subagents: readonly SessionDetailsSubagentItem[];
}): ReactElement | null {
  if (subagents.length === 0) return null;
  const runningCount = subagents.filter((item) => item.status === "running").length;
  const visible = subagents.slice(0, MAX_VISIBLE_SUBAGENTS);
  const remaining = subagents.length - visible.length;

  return (
    <div data-testid="session-details-subagents" className="py-2">
      <div className="flex items-center justify-between gap-2 px-4 pb-1.5">
        <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-muted-foreground/85">
          Subagents
        </span>
        <span
          className={cn(
            "text-[10.5px] font-medium tabular-nums",
            runningCount > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground",
          )}
        >
          {runningCount > 0 ? `${runningCount} running` : `${subagents.length} total`}
        </span>
      </div>
      <ul className="space-y-0.5 px-1.5">
        {visible.map((item) => {
          const meta = SUBAGENT_STATUS_META[item.status];
          return (
            <li
              key={item.id}
              className="flex items-center justify-between gap-2.5 rounded-lg px-2.5 py-1.5"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <span
                  className={cn("size-1.5 shrink-0 rounded-full", meta.dot)}
                  aria-hidden="true"
                />
                <span
                  className="truncate text-[12.5px] font-medium text-foreground"
                  title={item.label}
                >
                  {item.label}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums">
                {item.durationLabel ? (
                  <span className="font-mono text-muted-foreground/80">{item.durationLabel}</span>
                ) : null}
                <span className={cn("font-medium", meta.textClass)}>{meta.label}</span>
              </span>
            </li>
          );
        })}
        {remaining > 0 ? (
          <li className="px-2.5 pt-0.5 text-[11px] text-muted-foreground">+{remaining} earlier</li>
        ) : null}
      </ul>
    </div>
  );
}

function ContextWindowMeter({
  contextUsage,
}: {
  contextUsage: SessionDetailsContextUsage;
}): ReactElement {
  const { totalTokens, contextWindow, outputLimit } = contextUsage;
  const presentation =
    contextWindow && contextWindow > 0
      ? buildContextUsagePresentation({ totalTokens, contextWindow, outputLimit })
      : null;
  const severityStyles = presentation ? CONTEXT_SEVERITY_STYLES[presentation.severity] : null;
  const tokenSummary =
    contextWindow && contextWindow > 0
      ? `${formatCompactTokens(totalTokens)} / ${formatCompactTokens(contextWindow)}`
      : `${formatCompactTokens(totalTokens)} tokens`;
  const fillWidth = presentation ? Math.max(presentation.meterPercent, totalTokens > 0 ? 2 : 0) : 0;

  return (
    <div
      data-testid="session-details-context"
      className="bg-muted/20 px-4 py-3"
      aria-label={presentation?.accessibleLabel ?? `Session context: ${tokenSummary}`}
    >
      <div className="flex items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <span className="text-[11px] font-medium text-muted-foreground">Context</span>
          {presentation && severityStyles ? (
            <span
              className={cn("text-[11.5px] font-semibold tabular-nums", severityStyles.percent)}
            >
              {presentation.usageLabel}
            </span>
          ) : null}
        </div>
        <span className="font-mono text-[11px] font-medium tabular-nums text-muted-foreground">
          {tokenSummary}
        </span>
      </div>
      {presentation && severityStyles ? (
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted/90 ring-1 ring-inset ring-border/40">
          <div
            className={cn(
              "h-full rounded-full transition-[width] duration-300 ease-out",
              severityStyles.bar,
            )}
            style={{ width: `${fillWidth}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}

function SessionDetailsInspectorIcon({ className }: { className?: string }): ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <circle cx="8" cy="9.5" r="1.15" fill="currentColor" stroke="none" />
      <line x1="11.5" y1="9.5" x2="16.5" y2="9.5" />
      <circle cx="8" cy="14.5" r="1.15" fill="currentColor" stroke="none" />
      <line x1="11.5" y1="14.5" x2="15" y2="14.5" />
    </svg>
  );
}

/**
 * Floating session details overlay anchored in the top-right header of a created session,
 * consolidating workspace Git branch/diff stats, role, subagents, live MCP servers,
 * and context window usage.
 */
export function SessionDetailsOverlay({
  roleLabel,
  roleKindLabel,
  workingDirectory,
  isWorktree,
  branchName,
  gitSummary,
  onOpenDiffs,
  subagents,
  externalSessionId,
  contextUsage,
  mcp,
  className,
}: SessionDetailsOverlayProps): ReactElement {
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const mcpSupported = useSessionMcpCapability();
  const hasNotices =
    mcp?.mode === "readonly" && mcp.mcpNotices !== undefined && mcp.mcpNotices.length > 0;
  const handlePrefetch = useCallback(() => {
    prefetchSessionMcp(queryClient, mcp, mcpSupported);
  }, [mcp, mcpSupported, queryClient]);
  const handleOpenDiffs = onOpenDiffs
    ? () => {
        setOpen(false);
        onOpenDiffs();
      }
    : undefined;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <TooltipProvider disableHoverableContent>
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onPointerEnter={handlePrefetch}
                onFocus={handlePrefetch}
                data-testid="session-details-trigger"
                aria-label="Session details"
                className={cn(
                  "relative size-7 rounded-md text-foreground transition-[background-color,color,transform] duration-150 hover:bg-muted active:scale-[0.96] data-[state=open]:bg-muted",
                  className,
                )}
              >
                <SessionDetailsInspectorIcon className="size-4" />
                {hasNotices ? (
                  <span
                    data-testid="session-mcp-notice-indicator"
                    className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-warning-accent"
                  />
                ) : null}
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom">Session details</TooltipContent>
        </Tooltip>
      </TooltipProvider>

      <PopoverContent
        align="end"
        side="bottom"
        sideOffset={8}
        onOpenAutoFocus={(event) => event.preventDefault()}
        data-testid="session-details-overlay"
        className="w-[23.5rem] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border/90 bg-popover p-0 shadow-2xl shadow-black/15 dark:shadow-black/45"
      >
        <div className="divide-y divide-border/60">
          <WorkspaceGitSection
            workingDirectory={workingDirectory}
            isWorktree={isWorktree}
            branchName={branchName}
            gitSummary={gitSummary}
            roleLabel={roleLabel}
            roleKindLabel={roleKindLabel}
            externalSessionId={externalSessionId}
            onOpenDiffs={handleOpenDiffs}
          />

          {subagents && subagents.length > 0 ? <SubagentsSection subagents={subagents} /> : null}

          {mcp && mcpSupported ? (
            <SessionMcpInlineSection mcp={mcp} open={open} onNavigateAway={() => setOpen(false)} />
          ) : null}

          {contextUsage && contextUsage.totalTokens > 0 ? (
            <ContextWindowMeter contextUsage={contextUsage} />
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
