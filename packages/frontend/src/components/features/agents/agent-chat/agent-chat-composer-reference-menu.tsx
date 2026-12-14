import type { AgentFileSearchResult, AgentSubagentReference } from "@openducktor/core";
import { Bot, MessagesSquare } from "lucide-react";
import { Fragment, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import {
  AgentChatComposerMenu,
  AgentChatComposerMenuEmptyState,
  AgentChatComposerMenuRow,
  AgentChatComposerMenuSectionHeader,
} from "./agent-chat-composer-menu";
import {
  getComposerPopupOptionId,
  resolveAgentChatComposerReferenceMenuVisibility,
} from "./agent-chat-composer-menu-state";
import { AgentChatFileReferenceIcon } from "./agent-chat-file-reference-icon";
import type { SessionDirectoryEntry } from "@openducktor/contracts";
import { useMinuteClockLabel } from "@openducktor/frontend-core/lib/relative-time";
import {
  sessionDirectoryMenuActivity,
  sessionDirectoryMenuItem,
} from "@openducktor/frontend-core/sessions/session-directory-presentation";
import {
  referenceMenuSectionHeaders,
  type ReferenceMenuItem,
} from "@openducktor/frontend-core/sessions/composer/composer-autocomplete-filters";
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

  const sectionHeaders = referenceMenuSectionHeaders(items);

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
        const optionId = getComposerPopupOptionId(listboxId, index);
        const sectionLabel = sectionHeaders.get(index);
        return (
          <Fragment key={item.id}>
            {sectionLabel ? (
              <AgentChatComposerMenuSectionHeader label={sectionLabel} isFirst={index === 0} />
            ) : null}
            <ReferenceMenuItemRow
              item={item}
              optionId={optionId}
              isActive={isActive}
              onSelectSession={onSelectSession}
              onSelectSubagent={onSelectSubagent}
              onSelectFile={onSelectFile}
            />
          </Fragment>
        );
      })}
    </AgentChatComposerMenu>
  );
}

function ReferenceMenuItemRow({
  item,
  optionId,
  isActive,
  onSelectSession,
  onSelectSubagent,
  onSelectFile,
}: {
  item: ReferenceMenuItem;
  optionId: string;
  isActive: boolean;
  onSelectSession: (entry: SessionDirectoryEntry) => void;
  onSelectSubagent: (subagent: AgentSubagentReference) => void;
  onSelectFile: (result: AgentFileSearchResult) => void;
}): ReactElement {
  if (item.kind === "session") {
    return (
      <SessionReferenceMenuRow
        optionId={optionId}
        entry={item.entry}
        isActive={isActive}
        onSelect={onSelectSession}
      />
    );
  }
  if (item.kind === "subagent") {
    return (
      <SubagentReferenceMenuRow
        optionId={optionId}
        subagent={item.subagent}
        isActive={isActive}
        onSelect={onSelectSubagent}
      />
    );
  }
  return (
    <FileReferenceMenuRow
      optionId={optionId}
      result={item.result}
      isActive={isActive}
      onSelect={onSelectFile}
    />
  );
}

function SessionReferenceMenuRow({
  optionId,
  entry,
  isActive,
  onSelect,
}: {
  optionId: string;
  entry: SessionDirectoryEntry;
  isActive: boolean;
  onSelect: (entry: SessionDirectoryEntry) => void;
}): ReactElement {
  // The time since the last activity tells apart the sessions of one role. It updates each minute.
  const activity = useMinuteClockLabel((now) => sessionDirectoryMenuActivity(entry, now));
  const { title, subtitle } = sessionDirectoryMenuItem(entry);
  const singleLine = subtitle === null;
  return (
    <AgentChatComposerMenuRow
      optionId={optionId}
      isActive={isActive}
      className={singleLine ? "items-center" : undefined}
      onSelect={() => onSelect(entry)}
    >
      <span
        className={cn(
          "flex size-7 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-indigo-700 dark:bg-indigo-500/(--chip-fill) dark:text-indigo-300",
          !singleLine && "mt-0.5",
        )}
      >
        {entry.sideChat ? (
          <MessagesSquare aria-hidden="true" className="size-3.5" />
        ) : (
          <SessionIcon address={entry.address} />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 truncate text-sm font-medium text-foreground">{title}</span>
          {activity ? (
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{activity}</span>
          ) : null}
        </span>
        {subtitle ? (
          <span className="block truncate text-xs text-muted-foreground">{subtitle}</span>
        ) : null}
      </span>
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
    </AgentChatComposerMenuRow>
  );
}
