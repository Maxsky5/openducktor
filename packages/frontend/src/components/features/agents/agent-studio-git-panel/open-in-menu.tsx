import {
  ShortcutScope,
  ShortcutText,
  ShortcutButton,
} from "@/features/shortcuts/shortcut-controls";

import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";
import type { SystemOpenInToolId, SystemOpenInToolInfo } from "@openducktor/contracts";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, FolderOpen, LoaderCircle, RefreshCw } from "lucide-react";
import { type ReactElement, type ReactNode, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useOnSessionViewHide } from "@openducktor/frontend-core/sessions/navigation/session-view-context";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { OpenInToolIcon } from "./open-in-tool-metadata";
import { getDefaultOpenInTool, getOpenInToolLabel } from "./open-in-tool-metadata-model";
import { OPEN_IN_TOOLS_TEXT, useOpenInTools } from "./use-open-in-tools";

type OpenInMenuProps = {
  runnerId: string | null;
  contextMode: "repository" | "worktree";
  targetPath: string | null;
  targetLabel?: string;
  /** Why the folder cannot open. A caller without a target path always gives a reason. */
  disabledReason: string | null;
  onOpenInTool: (toolId: SystemOpenInToolId) => Promise<void>;
};

export function OpenInMenu({
  runnerId,
  contextMode,
  targetPath,
  targetLabel: targetLabelOverride,
  disabledReason,
  onOpenInTool,
}: OpenInMenuProps): ReactElement {
  const [isOpen, setIsOpen] = useState(false);
  // The menu stays mounted with its kept view, so a switch closes it.
  useOnSessionViewHide(() => setIsOpen(false));
  const [pendingToolId, setPendingToolId] = useState<SystemOpenInToolId | null>(null);
  const settingsQuery = useQuery({
    ...settingsSnapshotQueryOptions(),
    select: ({ system }) => system.preferredOpenInToolId,
  });
  const preferredToolId = settingsQuery.data;
  const {
    query: toolsQuery,
    isRefreshing: isRefreshingTools,
    refresh: refreshTools,
  } = useOpenInTools({ runnerId });
  const targetLabel =
    targetLabelOverride ?? (contextMode === "repository" ? "repository root" : "task worktree");

  const defaultTool = getDefaultOpenInTool(toolsQuery.data ?? [], preferredToolId);
  const alternativeTools = (toolsQuery.data ?? []).filter(
    (tool) => tool.toolId !== defaultTool?.toolId,
  );
  const isTriggerDisabled = disabledReason != null || pendingToolId !== null;
  const isDefaultActionDisabled =
    isTriggerDisabled || !settingsQuery.isSuccess || !toolsQuery.isSuccess;
  const hasMenuTrigger =
    settingsQuery.isError ||
    alternativeTools.length > 0 ||
    !toolsQuery.isSuccess ||
    defaultTool == null;

  const handleOpenInTool = async (toolId: SystemOpenInToolId): Promise<void> => {
    setPendingToolId(toolId);
    try {
      await onOpenInTool(toolId);
      setIsOpen(false);
    } catch (error) {
      toast.error(`Failed to open in ${getOpenInToolLabel(toolId)}`, {
        description: errorMessage(error),
      });
    } finally {
      setPendingToolId(null);
    }
  };

  const shortcutRoot = useRef<HTMLButtonElement>(null);
  const shortcutOwner = useLocalShortcuts(
    shortcutRoot,
    [
      {
        id: "content-external" as const,
        run: () => setIsOpen(true),
        disabledReason: disabledReason,
      },
    ],
    "[data-git-view]",
  );
  const defaultButton = (
    <OpenInDefaultButton
      targetLabel={targetLabel}
      tool={defaultTool}
      onOpen={handleOpenInTool}
      disabled={isDefaultActionDisabled}
      pendingToolId={pendingToolId}
      hasMenuTrigger={hasMenuTrigger}
    />
  );
  const menuTrigger = (
    <ShortcutButton
      shortcutId="content-external"
      type="button"
      variant="outline"
      size="sm"
      className="h-7 rounded-l-none border-l-0 px-1.5 text-[11px]"
      data-testid="agent-studio-git-open-in-trigger"
      ref={shortcutRoot}
      aria-label="Choose a different tool"
      disabled={isTriggerDisabled}
    >
      <ChevronDown className="size-3" />
    </ShortcutButton>
  );
  const trigger = hasMenuTrigger ? (
    <OpenInActionGroup>
      {defaultButton}
      {menuTrigger}
    </OpenInActionGroup>
  ) : (
    defaultButton
  );

  if (disabledReason) {
    return <DisabledOpenInTrigger disabledReason={disabledReason} trigger={trigger} />;
  }

  if (!hasMenuTrigger) {
    return defaultButton;
  }

  const renderMenuContent = (): ReactElement => {
    if (settingsQuery.isError) {
      return (
        <div role="alert" className="grid gap-2 p-3 text-sm">
          <p>Failed to load Open In preference: {errorMessage(settingsQuery.error)}</p>
          <Button
            variant="outline"
            disabled={settingsQuery.isFetching}
            onClick={() => void settingsQuery.refetch()}
          >
            Retry settings
          </Button>
        </div>
      );
    }

    if (toolsQuery.isPending) {
      return (
        <div className="flex items-center gap-2 p-3 text-sm text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" />
          <span>{OPEN_IN_TOOLS_TEXT.loading}</span>
        </div>
      );
    }

    if (toolsQuery.isError) {
      return (
        <div className="space-y-3 p-3" data-testid="agent-studio-git-open-in-error">
          <p className="text-sm text-foreground">{OPEN_IN_TOOLS_TEXT.failed}</p>
          <p className="text-[11px] text-muted-foreground">{errorMessage(toolsQuery.error)}</p>
          <OpenInRefreshButton
            isRefreshingTools={isRefreshingTools}
            label="Retry"
            onRefresh={() => void refreshTools()}
          />
        </div>
      );
    }

    return (
      <ScrollArea className="max-h-80">
        <div className="space-y-1 p-1">
          {alternativeTools.map((tool) => {
            const isPending = pendingToolId === tool.toolId;

            return (
              <Button
                key={tool.toolId}
                type="button"
                variant="ghost"
                className="h-auto w-full justify-start p-2 text-left text-sm"
                onClick={() => {
                  void handleOpenInTool(tool.toolId);
                }}
                disabled={pendingToolId !== null}
                data-testid={`agent-studio-git-open-in-item-${tool.toolId}`}
              >
                <OpenInToolIcon tool={tool} />
                <span className="min-w-0 flex-1 truncate">{getOpenInToolLabel(tool.toolId)}</span>
                {isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
              </Button>
            );
          })}
          {toolsQuery.data?.length === 0 ? (
            <div
              className="space-y-3 p-3 text-sm text-muted-foreground"
              data-testid="agent-studio-git-open-in-empty"
            >
              <p>{OPEN_IN_TOOLS_TEXT.empty}</p>
              <OpenInRefreshButton
                isRefreshingTools={isRefreshingTools}
                label="Refresh"
                onRefresh={() => void refreshTools()}
              />
            </div>
          ) : null}
        </div>
      </ScrollArea>
    );
  };

  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <OpenInActionGroup>
        {defaultButton}
        <Popover open={isOpen} onOpenChange={setIsOpen}>
          <Tooltip>
            <TooltipTrigger asChild>
              <PopoverTrigger asChild>{menuTrigger}</PopoverTrigger>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              <ShortcutText id="content-external" available={!isTriggerDisabled}>
                Choose a different tool
              </ShortcutText>
            </TooltipContent>
          </Tooltip>
          <PopoverContent align="end" className="w-80 p-0">
            <div className="border-b border-border px-3 py-2">
              <p className="text-xs font-medium text-foreground">Other tools for {targetLabel}</p>
              <p
                className="mt-1 truncate text-[11px] text-muted-foreground"
                title={targetPath ?? undefined}
              >
                {targetPath}
              </p>
            </div>

            {renderMenuContent()}
          </PopoverContent>
        </Popover>
      </OpenInActionGroup>
    </ShortcutScope>
  );
}

function OpenInDefaultButton({
  targetLabel,
  tool,
  onOpen,
  disabled,
  pendingToolId,
  hasMenuTrigger,
}: {
  targetLabel: string;
  tool: SystemOpenInToolInfo | null;
  onOpen: (toolId: SystemOpenInToolId) => Promise<void>;
  disabled: boolean;
  pendingToolId: SystemOpenInToolId | null;
  hasMenuTrigger: boolean;
}): ReactElement {
  const label = tool ? getOpenInToolLabel(tool.toolId) : "Open In";
  const icon = tool ? <OpenInToolIcon tool={tool} /> : <FolderOpen className="size-3.5" />;
  const isPending = tool != null && pendingToolId === tool.toolId;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={
            hasMenuTrigger
              ? "h-7 gap-1.5 rounded-r-none px-2 text-[11px]"
              : "h-7 gap-1.5 px-2 text-[11px]"
          }
          data-testid="agent-studio-git-open-in-default-button"
          aria-label={`Open ${targetLabel} in ${label}`}
          onClick={tool ? () => void onOpen(tool.toolId) : undefined}
          disabled={disabled || tool == null}
        >
          {isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : icon}
          <span className="truncate">{label}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        Open {targetLabel} in {label}
      </TooltipContent>
    </Tooltip>
  );
}

function DisabledOpenInTrigger({
  disabledReason,
  trigger,
}: {
  disabledReason: string;
  trigger: ReactElement;
}): ReactElement {
  const descriptionId = useId();

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="inline-flex cursor-not-allowed"
          data-testid="agent-studio-git-open-in-disabled-trigger"
        >
          {trigger}
          <span id={descriptionId} className="sr-only">
            {disabledReason}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-80">
        <p>{disabledReason}</p>
      </TooltipContent>
    </Tooltip>
  );
}

function OpenInActionGroup({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="flex items-center" data-testid="agent-studio-git-open-in-actions">
      {children}
    </div>
  );
}

function OpenInRefreshButton({
  isRefreshingTools,
  onRefresh,
  label,
}: {
  isRefreshingTools: boolean;
  onRefresh: () => void;
  label: string;
}): ReactElement {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-7 text-[11px]"
      onClick={onRefresh}
      disabled={isRefreshingTools}
    >
      {isRefreshingTools ? (
        <LoaderCircle className="size-3.5 animate-spin" />
      ) : (
        <RefreshCw className="size-3.5" />
      )}
      {label}
    </Button>
  );
}
