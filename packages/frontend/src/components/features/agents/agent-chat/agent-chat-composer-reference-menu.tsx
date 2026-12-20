import type { AgentFileSearchResult, AgentSubagentReference } from "@openducktor/core";
import { AgentRuntimeIcon } from "../agent-runtime-icon";
import {
  modelMenuText,
  type ModelMentionResults,
} from "@openducktor/frontend-core/sessions/composer/model-mentions";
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
import { modelMentionLabel, type SessionDirectoryEntry } from "@openducktor/contracts";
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
  filesOnly: boolean;
  subagentsError: string | null;
  isSubagentsLoading: boolean;
  onRetrySubagents: (() => void) | null;
  onSelectReference: (item: ReferenceMenuItem) => void;
  modelResults?: ModelMentionResults;
  /** The search of sessions failed. */
  sessionSearchError: string | null;
};

/** What the reference menu reads now, for its header. */
const referenceMenuLoadingText = (subagents: boolean, files: boolean): string | null => {
  if (subagents) return "Loading subagents";
  return files ? "Searching files" : null;
};

function SearchError({
  message,
  retry,
}: {
  message?: string | null | undefined;
  retry?: (() => void) | null | undefined;
}) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-sm text-destructive"
    >
      <span className="min-w-0 wrap-anywhere">{message}</span>
      {retry ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 shrink-0 px-2"
          onPointerDown={(event) => event.preventDefault()}
          onClick={retry}
        >
          Retry
        </Button>
      ) : null}
    </div>
  );
}

export function AgentChatComposerReferenceMenu({
  listboxId,
  items,
  activeIndex,
  fileSearchError,
  isFileSearchPending,
  isFileSearchLoading,
  filesOnly,
  subagentsError,
  isSubagentsLoading,
  onRetrySubagents,
  onSelectReference,
  modelResults,
  sessionSearchError,
}: AgentChatComposerReferenceMenuProps): ReactElement | null {
  const { showSubagentsLoading, showFileSearchLoading, showEmptyState, shouldRenderMenu } =
    resolveAgentChatComposerReferenceMenuVisibility({
      itemCount: items.length,
      modelResults,
      sessionSearchError,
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
      loading={
        modelResults?.isLoading
          ? "Loading models"
          : referenceMenuLoadingText(showSubagentsLoading, showFileSearchLoading)
      }
      feedback={
        <>
          <SearchError message={subagentsError} retry={onRetrySubagents} />
          <SearchError message={sessionSearchError} />
          <SearchError message={fileSearchError} />
          <SearchError message={modelResults?.error} retry={modelResults?.retry} />
          {showEmptyState ? (
            <AgentChatComposerMenuEmptyState
              title={
                modelResults?.notice ?? (filesOnly ? "No files found." : "No references found.")
              }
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
              onSelect={() => onSelectReference(item)}
            />
          </Fragment>
        );
      })}
    </AgentChatComposerMenu>
  );
}

type ReferenceRowProps = {
  optionId: string;
  isActive: boolean;
  onSelect: () => void;
};

function ReferenceMenuItemRow({
  item,
  ...props
}: ReferenceRowProps & { item: ReferenceMenuItem }): ReactElement {
  switch (item.kind) {
    case "session":
      return <SessionReferenceMenuRow {...props} entry={item.entry} />;
    case "subagent":
      return <SubagentReferenceMenuRow {...props} subagent={item.subagent} />;
    case "file":
      return <FileReferenceMenuRow {...props} result={item.result} />;
    case "model": {
      const { title, subtitle, description } = modelMenuText(item);
      return (
        <AgentChatComposerMenuRow {...props}>
          <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-muted">
            <AgentRuntimeIcon runtimeKind={item.target.runtimeKind} />
          </span>
          <span className="min-w-0 flex-1" title={modelMentionLabel(item.target)}>
            <span className="block truncate text-sm font-medium">{title}</span>
            <span className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-muted-foreground">
              <span className="truncate">{subtitle}</span>
              {description && (
                <span className="max-w-full truncate font-mono text-[11px]">{description}</span>
              )}
            </span>
          </span>
        </AgentChatComposerMenuRow>
      );
    }
  }
}

function SessionReferenceMenuRow({
  entry,
  ...props
}: ReferenceRowProps & { entry: SessionDirectoryEntry }): ReactElement {
  // The time since the last activity tells apart the sessions of one role. It updates each minute.
  const activity = useMinuteClockLabel((now) => sessionDirectoryMenuActivity(entry, now));
  const { title, subtitle } = sessionDirectoryMenuItem(entry);
  const singleLine = subtitle === null;
  return (
    <AgentChatComposerMenuRow {...props} className={singleLine ? "items-center" : undefined}>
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

function SubagentReferenceMenuRow({
  subagent,
  ...props
}: ReferenceRowProps & { subagent: AgentSubagentReference }): ReactElement {
  return (
    <AgentChatComposerMenuRow {...props}>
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

function FileReferenceMenuRow({
  result,
  ...props
}: ReferenceRowProps & { result: AgentFileSearchResult }): ReactElement {
  return (
    <AgentChatComposerMenuRow {...props}>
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
