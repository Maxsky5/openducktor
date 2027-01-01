import {
  modelMentionLabel,
  type PullRequestSearchItem,
  type SessionDirectoryEntry,
} from "@openducktor/contracts";
import type {
  AgentFileSearchResult,
  AgentSkillReference,
  AgentSlashCommand,
  AgentSubagentReference,
} from "@openducktor/core";
import { useMinuteClockLabel } from "@openducktor/frontend-core/lib/relative-time";
import type { ReferenceMenuItem } from "@openducktor/frontend-core/sessions/composer/composer-autocomplete-filters";
import { modelMenuText } from "@openducktor/frontend-core/sessions/composer/model-mentions";
import {
  sessionDirectoryMenuActivity,
  sessionDirectoryMenuItem,
} from "@openducktor/frontend-core/sessions/session-directory-presentation";
import { PULL_REQUEST_STATE_LABELS } from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";
import { Bot, ChevronRight, MessagesSquare, ScrollText, Terminal } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import {
  PULL_REQUEST_STATE_ICON_CLASS_NAMES,
  PULL_REQUEST_STATE_ICONS,
} from "@/components/features/pull-request-state-icon";
import { cn } from "@/lib/utils";
import { AgentRuntimeIcon } from "../../agent-runtime-icon";
import { AgentChatFileReferenceIcon } from "../agent-chat-file-reference-icon";
import { SessionIcon } from "../agent-chat-session-icon";
import { ComposerMenuRow } from "./composer-menu-list";

/** What each row of the menu gets from the list. */
export type ComposerMenuRowProps = {
  optionId: string;
  isActive: boolean;
  onSelect: () => void;
};

/** The round icon at the start of a row. */
function RowIcon({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}): ReactElement {
  return (
    <span
      className={cn(
        "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full",
        className,
      )}
    >
      {children}
    </span>
  );
}

const ROW_TITLE_CLASS_NAME = "block truncate text-sm font-medium text-foreground";
const ROW_SUBTITLE_CLASS_NAME = "block truncate text-xs text-muted-foreground";

function RowDescription({ text }: { text: string | undefined }): ReactElement | null {
  return text ? <span className="line-clamp-2 text-xs text-muted-foreground">{text}</span> : null;
}

export function SlashCommandMenuRow({
  command,
  ...props
}: ComposerMenuRowProps & { command: AgentSlashCommand }): ReactElement {
  return (
    <ComposerMenuRow {...props}>
      <RowIcon className="bg-muted text-muted-foreground dark:bg-yellow-500/(--chip-fill) dark:text-yellow-300">
        <Terminal className="size-3.5" />
      </RowIcon>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-medium text-foreground">
          <span className="min-w-0 truncate">/{command.trigger}</span>
          {command.source ? (
            <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground dark:bg-yellow-500/(--chip-fill) dark:text-yellow-200">
              {command.source}
            </span>
          ) : null}
          {/* The hint wraps to its own line when the menu is narrow. */}
          {command.hints.length > 0 ? (
            <span className="font-mono text-xs font-normal text-muted-foreground">
              {command.hints.join(" ")}
            </span>
          ) : null}
        </span>
        <RowDescription text={command.description} />
      </span>
      <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
    </ComposerMenuRow>
  );
}

export function SkillMenuRow({
  skill,
  ...props
}: ComposerMenuRowProps & { skill: AgentSkillReference }): ReactElement {
  return (
    <ComposerMenuRow {...props}>
      <RowIcon className="bg-purple-100 text-purple-700 dark:bg-purple-500/(--chip-fill) dark:text-purple-300">
        <ScrollText className="size-3.5" />
      </RowIcon>
      <span className="min-w-0 flex-1">
        <span className={ROW_TITLE_CLASS_NAME}>${skill.name}</span>
        <span className={ROW_SUBTITLE_CLASS_NAME}>
          {skill.displayName ?? skill.title ?? skill.name}
        </span>
        <RowDescription text={skill.description} />
      </span>
      <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
    </ComposerMenuRow>
  );
}

export function PullRequestMenuRow({
  pullRequest,
  ...props
}: ComposerMenuRowProps & { pullRequest: PullRequestSearchItem }): ReactElement {
  const StateIcon = PULL_REQUEST_STATE_ICONS[pullRequest.state];
  return (
    <ComposerMenuRow {...props}>
      <RowIcon className={cn("bg-muted", PULL_REQUEST_STATE_ICON_CLASS_NAMES[pullRequest.state])}>
        <StateIcon className="size-3.5" aria-hidden="true" />
      </RowIcon>
      <span className="min-w-0 flex-1">
        {/* Two lines of title help the user tell similar pull requests apart. */}
        <span className="line-clamp-2 break-words text-sm font-medium text-foreground">
          {pullRequest.title}
        </span>
        <span className="block text-xs tabular-nums text-muted-foreground">
          #{pullRequest.number} · {PULL_REQUEST_STATE_LABELS[pullRequest.state]}
        </span>
      </span>
    </ComposerMenuRow>
  );
}

export function ReferenceMenuRow({
  item,
  ...props
}: ComposerMenuRowProps & { item: ReferenceMenuItem }): ReactElement {
  switch (item.kind) {
    case "session":
      return <SessionMenuRow {...props} entry={item.entry} />;
    case "subagent":
      return <SubagentMenuRow {...props} subagent={item.subagent} />;
    case "file":
      return <FileMenuRow {...props} file={item.result} />;
    case "model": {
      const { title, subtitle, description } = modelMenuText(item);
      return (
        <ComposerMenuRow {...props}>
          <RowIcon className="bg-muted">
            <AgentRuntimeIcon runtimeKind={item.target.runtimeKind} />
          </RowIcon>
          <span className="min-w-0 flex-1" title={modelMentionLabel(item.target)}>
            <span className="block truncate text-sm font-medium">{title}</span>
            <span className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-muted-foreground">
              <span className="truncate">{subtitle}</span>
              {description && (
                <span className="max-w-full truncate font-mono text-[11px]">{description}</span>
              )}
            </span>
          </span>
        </ComposerMenuRow>
      );
    }
  }
}

function SessionMenuRow({
  entry,
  ...props
}: ComposerMenuRowProps & { entry: SessionDirectoryEntry }): ReactElement {
  // The time since the last activity tells apart the sessions of one role. It updates each minute.
  const activity = useMinuteClockLabel((now) => sessionDirectoryMenuActivity(entry, now));
  const { title, subtitle } = sessionDirectoryMenuItem(entry);
  const singleLine = subtitle === null;
  return (
    <ComposerMenuRow {...props} className={singleLine ? "items-center" : undefined}>
      <RowIcon
        className={cn(
          "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/(--chip-fill) dark:text-indigo-300",
          singleLine && "mt-0",
        )}
      >
        {entry.sideChat ? (
          <MessagesSquare aria-hidden="true" className="size-3.5" />
        ) : (
          <SessionIcon address={entry.address} />
        )}
      </RowIcon>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 truncate text-sm font-medium text-foreground">{title}</span>
          {activity ? (
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{activity}</span>
          ) : null}
        </span>
        {subtitle ? <span className={ROW_SUBTITLE_CLASS_NAME}>{subtitle}</span> : null}
      </span>
    </ComposerMenuRow>
  );
}

function SubagentMenuRow({
  subagent,
  ...props
}: ComposerMenuRowProps & { subagent: AgentSubagentReference }): ReactElement {
  return (
    <ComposerMenuRow {...props}>
      <RowIcon className="bg-teal-100 text-teal-700 dark:bg-teal-500/(--chip-fill) dark:text-teal-300">
        <Bot className="size-3.5" />
      </RowIcon>
      <span className="min-w-0 flex-1">
        <span className={ROW_TITLE_CLASS_NAME}>@{subagent.name}</span>
        <span className={ROW_SUBTITLE_CLASS_NAME}>{subagent.label ?? subagent.name}</span>
        <RowDescription text={subagent.description} />
      </span>
    </ComposerMenuRow>
  );
}

function FileMenuRow({
  file,
  ...props
}: ComposerMenuRowProps & { file: AgentFileSearchResult }): ReactElement {
  return (
    <ComposerMenuRow {...props}>
      <RowIcon className="bg-muted text-muted-foreground dark:bg-sky-500/(--chip-fill)">
        <AgentChatFileReferenceIcon
          kind={file.kind}
          path={file.path}
          className="text-muted-foreground"
        />
      </RowIcon>
      <span className="min-w-0 flex-1">
        <span className={ROW_TITLE_CLASS_NAME}>{file.name}</span>
        <span className={ROW_SUBTITLE_CLASS_NAME}>{file.path}</span>
      </span>
    </ComposerMenuRow>
  );
}
