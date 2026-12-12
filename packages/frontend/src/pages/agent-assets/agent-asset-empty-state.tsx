import type { AgentAssetKind, RuntimeKind } from "@openducktor/contracts";
import {
  Blocks,
  Bot,
  type LucideIcon,
  Plus,
  RefreshCcw,
  Search,
  Server,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { workspaceCheckoutMissingMessage } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { Button } from "@/components/ui/button";
import { KIND_LABELS, runtimeList } from "./agent-asset-labels";

const KIND_ICONS = { mcp_server: Server, skill: Sparkles, subagent: Bot } as const;

const KIND_HINTS = {
  mcp_server: "MCP servers give the agents tools, such as a browser or a documentation search.",
  skill: "Skills give the agents instructions that they load when a task needs them.",
  subagent: "Subagents are agents with their own instructions that an agent can call.",
} satisfies Record<AgentAssetKind, string>;

const SEARCH_HINTS = {
  mcp_server: "Try another name.",
  skill: "Try another name or a word of the description.",
  subagent: "Try another name or a word of the description.",
} satisfies Record<AgentAssetKind, string>;

function EmptyStateFrame({
  Icon,
  title,
  hint,
  tone = "neutral",
  children,
}: {
  Icon: LucideIcon;
  title: string;
  hint: string;
  tone?: "neutral" | "warning";
  children?: ReactNode;
}): ReactElement {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
      <span
        className={
          tone === "warning"
            ? "flex size-10 items-center justify-center rounded-full bg-warning-surface text-warning-muted"
            : "flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground"
        }
      >
        <Icon className="size-5" aria-hidden />
      </span>
      <div className="flex max-w-sm flex-col gap-1">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-sm text-muted-foreground">{hint}</p>
      </div>
      {children}
    </div>
  );
}

export function AgentAssetNoMatches({
  kind,
  onClearSearch,
}: {
  kind: AgentAssetKind;
  onClearSearch: () => void;
}): ReactElement {
  return (
    <EmptyStateFrame
      Icon={Search}
      title={`No ${KIND_LABELS[kind].nouns} match the search`}
      hint={SEARCH_HINTS[kind]}
    >
      <Button type="button" size="sm" variant="outline" onClick={onClearSearch}>
        Clear search
      </Button>
    </EmptyStateFrame>
  );
}

export function AgentAssetNoAssets({
  kind,
  onCreate,
}: {
  kind: AgentAssetKind;
  onCreate: (() => void) | null;
}): ReactElement {
  return (
    <EmptyStateFrame
      Icon={KIND_ICONS[kind]}
      title={`No ${KIND_LABELS[kind].nouns} yet`}
      hint={KIND_HINTS[kind]}
    >
      {onCreate ? (
        <Button type="button" size="sm" className="gap-1.5" onClick={onCreate}>
          <Plus className="size-3.5" aria-hidden />
          New {KIND_LABELS[kind].noun}
        </Button>
      ) : null}
    </EmptyStateFrame>
  );
}

/**
 * The empty list of a kind when the assets of some runtimes did not load: the list does not show
 * their assets, so it cannot say that there are none. The runtime status above names the causes.
 */
export function AgentAssetLoadFailed({
  kind,
  failedRuntimes,
  othersLoaded,
  isRetrying,
  onRetry,
}: {
  kind: AgentAssetKind;
  failedRuntimes: readonly RuntimeKind[];
  /** True when another runtime loaded its assets, and it has none of this kind. */
  othersLoaded: boolean;
  isRetrying: boolean;
  onRetry: () => void;
}): ReactElement {
  const nouns = KIND_LABELS[kind].nouns;
  return (
    <EmptyStateFrame
      Icon={TriangleAlert}
      tone="warning"
      title={`The ${nouns} of ${runtimeList(failedRuntimes)} did not load`}
      hint={
        othersLoaded
          ? `The other runtimes have no ${nouns}. See the cause above, then try again.`
          : "See the cause above, then try again."
      }
    >
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="gap-1.5"
        disabled={isRetrying}
        onClick={onRetry}
      >
        <RefreshCcw className={isRetrying ? "size-3.5 animate-spin" : "size-3.5"} aria-hidden />
        Try again
      </Button>
    </EmptyStateFrame>
  );
}

/** The page of a remote host that does not serve agent assets yet. */
export function AgentAssetsUnavailable(): ReactElement {
  return (
    <EmptyStateFrame
      Icon={Blocks}
      title="This host has no agent assets yet"
      hint="Update OpenDucktor on the host to manage its skills, subagents, and MCP servers here."
    />
  );
}

/** The page of a workspace that has no repository folder on this computer. */
export function AgentAssetCheckoutMissing({
  workspaceName,
}: {
  workspaceName: string;
}): ReactElement {
  return (
    <EmptyStateFrame
      Icon={TriangleAlert}
      tone="warning"
      title="The assets of this workspace did not load"
      hint={workspaceCheckoutMissingMessage(workspaceName)}
    />
  );
}
