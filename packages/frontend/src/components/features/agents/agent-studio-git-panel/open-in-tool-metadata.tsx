import {
  SYSTEM_OPEN_IN_TOOL_KINDS,
  type SystemOpenInToolId,
  type SystemOpenInToolInfo,
  type SystemOpenInToolKind,
} from "@openducktor/contracts";
import { AppWindowMac, FolderOpen, type LucideIcon, Terminal } from "lucide-react";
import type { ReactElement } from "react";
import { cn } from "@/lib/utils";

const FALLBACK_ICONS = {
  file_manager: FolderOpen,
  terminal: Terminal,
  editor: AppWindowMac,
} satisfies Record<SystemOpenInToolKind, LucideIcon>;

function OpenInFallbackIcon({
  toolId,
  className,
}: {
  toolId: SystemOpenInToolId;
  className: string | undefined;
}): ReactElement {
  const Icon = FALLBACK_ICONS[SYSTEM_OPEN_IN_TOOL_KINDS[toolId]];

  return (
    <span
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground",
        className,
      )}
      data-testid={`agent-studio-git-open-in-icon-${toolId}`}
      aria-hidden="true"
    >
      <Icon className="size-3.5" />
    </span>
  );
}

/** The app icon, or an icon of its kind. `className` can make it smaller, such as in a menu. */
export function OpenInToolIcon({
  tool,
  className,
}: {
  tool: SystemOpenInToolInfo;
  className?: string;
}): ReactElement {
  if (tool.iconDataUrl) {
    return (
      <img
        src={tool.iconDataUrl}
        alt=""
        className={cn("size-6 shrink-0 rounded-md", className)}
        data-testid={`agent-studio-git-open-in-icon-${tool.toolId}`}
        aria-hidden="true"
      />
    );
  }

  return <OpenInFallbackIcon toolId={tool.toolId} className={className} />;
}
