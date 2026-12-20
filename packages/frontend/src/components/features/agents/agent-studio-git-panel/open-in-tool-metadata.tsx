import type { SystemOpenInToolId, SystemOpenInToolInfo } from "@openducktor/contracts";
import { AppWindowMac, FolderOpen, Terminal } from "lucide-react";
import type { ReactElement } from "react";
import { cn } from "@/lib/utils";
import { getOpenInToolFallbackKind } from "./open-in-tool-metadata-model";

function fallbackIconForTool(toolId: SystemOpenInToolId) {
  const fallbackKind = getOpenInToolFallbackKind(toolId);

  if (fallbackKind === "finder") {
    return FolderOpen;
  }

  if (fallbackKind === "terminal") {
    return Terminal;
  }

  return AppWindowMac;
}

function OpenInFallbackIcon({
  toolId,
  className,
}: {
  toolId: SystemOpenInToolId;
  className: string | undefined;
}): ReactElement {
  const Icon = fallbackIconForTool(toolId);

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
