import type { AgentFileSearchResult, AgentSubagentReference } from "@openducktor/core";
import { Bot, ChevronRight } from "lucide-react";
import type { ReactElement } from "react";
import { Button } from "@/components/ui/button";
import {
  AgentChatComposerMenu,
  AgentChatComposerMenuEmptyState,
  AgentChatComposerMenuRow,
} from "./agent-chat-composer-menu";
import {
  getComposerPopupOptionId,
  resolveAgentChatComposerReferenceMenuVisibility,
} from "./agent-chat-composer-menu-state";
import { AgentChatFileReferenceIcon } from "./agent-chat-file-reference-icon";
import type { SessionDirectoryEntry } from "@openducktor/contracts";
import { useMinuteClockLabel } from "@openducktor/frontend-core/lib/relative-time";
import {
  sessionDirectoryMenuItem,
  sessionDirectoryMenuSubtitle,
} from "@openducktor/frontend-core/sessions/session-directory-presentation";
import type { ReferenceMenuItem } from "@openducktor/frontend-core/sessions/composer/composer-autocomplete-filters";
import { cn } from "@/lib/utils";
import { SessionIcon } from "./agent-chat-session-icon";

type AgentChatComposerReferenceMenuProps = {
  listboxId: string;
  items: ReferenceMenuItem[];
  activeIndex: number;
  fileSearchError: string | null;
  isFileSearchPending: boolean;
  isFileSearchLoading: boolean;
  supportsSubagentReferences: boolean;
  subagentsError: string | null;
  isSubagentsLoading: boolean;
  onRetrySubagents: (() => void) | null;
  onSelectFile: (result: AgentFileSearchResult) => void;
  onSelectSubagent: (subagent: AgentSubagentReference) => void;
  onSelectSession: (entry: SessionDirectoryEntry) => void;
  /** The search of sessions failed. */
  sessionSearchError: string | null;
};

/** What the reference menu reads now, for its header. */
const referenceMenuLoadingText = (subagents: boolean, files: boolean): string | null => {
  if (subagents) return "Loading subagents";
  return files ? "Searching files" : null;
};

export function AgentChatComposerReferenceMenu({
  listboxId,
  items,
  activeIndex,
  fileSearchError,
  isFileSearchPending,
  isFileSearchLoading,
  supportsSubagentReferences,
  subagentsError,
  isSubagentsLoading,
  onRetrySubagents,
  onSelectFile,
  onSelectSubagent,
  onSelectSession,
  sessionSearchError,
}: AgentChatComposerReferenceMenuProps): ReactElement | null {
  const { showSubagentsLoading, showFileSearchLoading, showEmptyState, shouldRenderMenu } =
    resolveAgentChatComposerReferenceMenuVisibility({
      itemCount: items.length,
      fileSearchError,
      isFileSearchPending,
      isFileSearchLoading,
      subagentsError,
      isSubagentsLoading,
    });

  if (!shouldRenderMenu) {
    return null;
  }

  return (
    <AgentChatComposerMenu
      listboxId={listboxId}
      label="References"
      activeIndex={activeIndex}
      items={items}
      loading={referenceMenuLoadingText(showSubagentsLoading, showFileSearchLoading)}
      feedback={
        <>
          {subagentsError ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-sm text-destructive"
            >
              <span className="min-w-0">{subagentsError}</span>
              {onRetrySubagents ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 shrink-0 px-2"
                  onClick={onRetrySubagents}
                >
                  Retry
                </Button>
              ) : null}
            </div>
          ) : null}
          {sessionSearchError ? (
            <div role="alert" className="border-b border-border px-3 py-2 text-sm text-destructive">
              {sessionSearchError}
            </div>
          ) : null}
          {fileSearchError ? (
            <div role="alert" className="border-b border-border px-3 py-2 text-sm text-destructive">
              {fileSearchError}
            </div>
          ) : null}
          {showEmptyState ? (
            <AgentChatComposerMenuEmptyState
              title={supportsSubagentReferences ? "No references found." : "No files found."}
            />
          ) : null}
        </>
      }
    >
      {items.map((item, index) => {
        const isActive = index === activeIndex;
        if (item.kind === "session") {
          const nextItem = items[index + 1];
          const isEndOfCurrentContextGroup =
            item.entry.inCurrentContext === true &&
            nextItem !== undefined &&
            !(nextItem.kind === "session" && nextItem.entry.inCurrentContext === true);
          return (
            <SessionReferenceMenuRow
              key={item.id}
              optionId={getComposerPopupOptionId(listboxId, index)}
              entry={item.entry}
              isActive={isActive}
              showGroupDivider={isEndOfCurrentContextGroup}
              onSelect={onSelectSession}
            />
          );
        }
        if (item.kind === "subagent") {
          return (
            <SubagentReferenceMenuRow
              key={item.id}
              optionId={getComposerPopupOptionId(listboxId, index)}
              subagent={item.subagent}
              isActive={isActive}
              onSelect={onSelectSubagent}
            />
          );
        }
        return (
          <FileReferenceMenuRow
            key={item.id}
            optionId={getComposerPopupOptionId(listboxId, index)}
            result={item.result}
            isActive={isActive}
            onSelect={onSelectFile}
          />
        );
      })}
    </AgentChatComposerMenu>
  );
}

function SessionReferenceMenuRow({
  optionId,
  entry,
  isActive,
  showGroupDivider,
  onSelect,
}: {
  optionId: string;
  entry: SessionDirectoryEntry;
  isActive: boolean;
  showGroupDivider: boolean;
  onSelect: (entry: SessionDirectoryEntry) => void;
}): ReactElement {
  // The time since the last activity tells apart the sessions of one role. It updates each minute.
  const subtitle = useMinuteClockLabel((now) => sessionDirectoryMenuSubtitle(entry, now));
  const { title, badge, inCurrentContext } = sessionDirectoryMenuItem(entry);
  return (
    <AgentChatComposerMenuRow
      optionId={optionId}
      isActive={isActive}
      className={showGroupDivider ? "border-b border-border" : undefined}
      onSelect={() => onSelect(entry)}
    >
      <span
        className={cn(
          "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full",
          inCurrentContext
            ? "bg-info-tint text-info-muted ring-1 ring-info-border"
            : "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/(--chip-fill) dark:text-indigo-300",
        )}
      >
        <SessionIcon entry={entry} address={entry.address} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="min-w-0 truncate text-sm font-medium text-foreground">{title}</span>
          {badge ? (
            <span className="shrink-0 rounded-full border border-info-border bg-info-surface px-1.5 py-0.5 text-[10px] font-medium leading-none text-info-muted">
              {badge}
            </span>
          ) : null}
        </span>
        <span className="block truncate text-xs text-muted-foreground">{subtitle}</span>
      </span>
      <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
    </AgentChatComposerMenuRow>
  );
}

type SubagentReferenceMenuRowProps = {
  optionId: string;
  subagent: AgentSubagentReference;
  isActive: boolean;
  onSelect: (subagent: AgentSubagentReference) => void;
};

function SubagentReferenceMenuRow({
  optionId,
  subagent,
  isActive,
  onSelect,
}: SubagentReferenceMenuRowProps): ReactElement {
  return (
    <AgentChatComposerMenuRow
      optionId={optionId}
      isActive={isActive}
      onSelect={() => onSelect(subagent)}
    >
      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-teal-100 text-teal-700 dark:bg-teal-500/(--chip-fill) dark:text-teal-300">
        <Bot className="size-3.5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">@{subagent.name}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {subagent.label ?? subagent.name}
        </span>
        {subagent.description ? (
          <span className="line-clamp-2 text-xs text-muted-foreground">{subagent.description}</span>
        ) : null}
      </span>
      <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
    </AgentChatComposerMenuRow>
  );
}

type FileReferenceMenuRowProps = {
  optionId: string;
  result: AgentFileSearchResult;
  isActive: boolean;
  onSelect: (result: AgentFileSearchResult) => void;
};

function FileReferenceMenuRow({
  optionId,
  result,
  isActive,
  onSelect,
}: FileReferenceMenuRowProps): ReactElement {
  return (
    <AgentChatComposerMenuRow
      optionId={optionId}
      isActive={isActive}
      onSelect={() => onSelect(result)}
    >
      <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground dark:bg-sky-500/(--chip-fill)">
        <AgentChatFileReferenceIcon
          kind={result.kind}
          path={result.path}
          className="text-muted-foreground"
        />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">{result.name}</span>
        <span className="block truncate text-xs text-muted-foreground">{result.path}</span>
      </span>
      <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
    </AgentChatComposerMenuRow>
  );
}
