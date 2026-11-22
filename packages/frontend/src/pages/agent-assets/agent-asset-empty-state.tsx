import type { AgentAssetKind } from "@openducktor/contracts";
import { Blocks, Bot, type LucideIcon, Plus, Search, Server, Sparkles } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { KIND_LABELS } from "./agent-asset-labels";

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
  children,
}: {
  Icon: LucideIcon;
  title: string;
  hint: string;
  children?: ReactNode;
}): ReactElement {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
      <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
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
