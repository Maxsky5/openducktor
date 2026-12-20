import type { SessionChipRuntime } from "@openducktor/frontend-core/sessions/session-directory-presentation";
import { sessionRoleOf } from "@openducktor/frontend-core/sessions/session-role-icon";
import {
  type SessionChipDisplays,
  sessionChipDisplayOf,
  sessionDirectoryKindLabel,
  sessionDirectoryMenuItem,
} from "@openducktor/frontend-core/sessions/session-directory-presentation";
import type {
  AgentFileSearchResult,
  AgentFileSearchResultKind,
  AgentSkillReference,
  AgentSlashCommand,
  AgentSubagentReference,
} from "@openducktor/core";
import {
  formatModelMention,
  RUNTIME_DESCRIPTORS_BY_KIND,
  type PullRequestSearchItem,
} from "@openducktor/contracts";
import {
  modelMenuText,
  type ModelMenuItem,
} from "@openducktor/frontend-core/sessions/composer/model-mentions";
import {
  type AgentChatComposerDraft,
  type AgentChatComposerDraftEdit,
  type AgentChatComposerSegment,
  readFileTriggerMatchForDraft,
  readPullRequestTriggerMatchForDraft,
  readSkillTriggerMatchForDraft,
  readSlashTriggerMatchForDraft,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import {
  formatTerminalExcerptName,
  formatTerminalExcerptRowRange,
  formatTerminalExcerptSource,
} from "@openducktor/frontend-core/terminals/terminal-excerpt";
import {
  isReferenceTriggerAvailable,
  referenceDraftEdit,
  type ReferenceMenuItem,
  type ReferenceTriggerSupport,
} from "@openducktor/frontend-core/sessions/composer/composer-autocomplete-filters";
import {
  PULL_REQUEST_STATE_LABELS,
  pullRequestChipLabel,
} from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";
import type { SessionDirectoryEntry } from "@openducktor/contracts";

export type ComposerChipKind =
  | "model"
  | "file"
  | "subagent"
  | "slash_command"
  | "skill"
  | "terminal_excerpt"
  | "pull_request"
  | "session_task"
  | "session_chat";

/** One piece of the composer draft: an editable text run or a non-editable chip. */
export type ComposerToken =
  | { kind: "text"; segmentId: string; text: string }
  | {
      kind: "chip";
      segmentId: string;
      chip: ComposerChipKind;
      /**
       * The text of the desktop chip: a file name, a skill or subagent name, `/trigger`, or a pull
       * request number such as `#42`.
       */
      label: string;
      /** The chip as plain text, with its trigger prefix, such as `@worker` or `$lint`. */
      text: string;
      /** The kind of a file reference, which picks the chip icon. */
      fileKind: AgentFileSearchResultKind;
      /** True if the session or model is unavailable. */
      unavailable: boolean;
      /** The role of a task session chip, which picks its role icon. */
      runtime?: SessionChipRuntime | undefined;
      sessionRole?: string | null;
    };

const NO_CHIP_DISPLAYS: SessionChipDisplays = {};

const chipFor = (
  segment: Exclude<AgentChatComposerSegment, { kind: "text" }>,
  displays: SessionChipDisplays,
): Extract<ComposerToken, { kind: "chip" }> => {
  switch (segment.kind) {
    case "model_mention": {
      const display = displays[segment.id];
      return {
        kind: "chip",
        segmentId: segment.id,
        chip: "model",
        runtime: RUNTIME_DESCRIPTORS_BY_KIND[segment.target.runtimeKind],
        label: display?.label ?? segment.target.modelId,
        text: formatModelMention(segment.target),
        fileKind: "default",
        unavailable: display?.unavailable ?? false,
      };
    }
    case "file_reference":
      return {
        kind: "chip",
        segmentId: segment.id,
        chip: "file",
        label: segment.file.name,
        text: segment.file.name,
        fileKind: segment.file.kind,
        unavailable: false,
      };
    case "subagent_reference":
      return {
        kind: "chip",
        segmentId: segment.id,
        chip: "subagent",
        label: segment.subagent.name,
        text: `@${segment.subagent.name}`,
        fileKind: "default",
        unavailable: false,
      };
    case "slash_command":
      return {
        kind: "chip",
        segmentId: segment.id,
        chip: "slash_command",
        label: `/${segment.command.trigger}`,
        text: `/${segment.command.trigger}`,
        fileKind: "default",
        unavailable: false,
      };
    case "skill_mention":
      return {
        kind: "chip",
        segmentId: segment.id,
        chip: "skill",
        label: segment.skill.name,
        text: `$${segment.skill.name}`,
        fileKind: "default",
        unavailable: false,
      };
    case "terminal_excerpt":
      return {
        kind: "chip",
        segmentId: segment.id,
        chip: "terminal_excerpt",
        label: `${formatTerminalExcerptName(segment.excerpt.terminalName)} ${formatTerminalExcerptRowRange(segment.excerpt.firstRow, segment.excerpt.lastRow)}`,
        text: formatTerminalExcerptSource(segment.excerpt),
        fileKind: "default",
        unavailable: false,
      };
    case "pull_request_reference":
      return {
        kind: "chip",
        segmentId: segment.id,
        chip: "pull_request",
        label: pullRequestChipLabel(segment.pullRequest),
        text: pullRequestChipLabel(segment.pullRequest),
        fileKind: "default",
        unavailable: false,
      };
    case "session_mention": {
      const display = sessionChipDisplayOf(segment, displays);
      return {
        kind: "chip",
        segmentId: segment.id,
        chip: segment.session.kind === "task" ? "session_task" : "session_chat",
        label: display.label,
        text: display.label,
        fileKind: "default",
        unavailable: display.unavailable,
        ...(display.runtime && { runtime: display.runtime }),
        sessionRole: sessionRoleOf(segment.session),
      };
    }
  }
};

const subagentLabel = (subagent: AgentSubagentReference): string => subagent.label ?? subagent.name;

const skillLabel = (skill: AgentSkillReference): string =>
  skill.displayName ?? skill.title ?? skill.name;

/**
 * The text runs and chips of a draft, in segment order. A session chip shows the display of its
 * session, else the title that the draft holds.
 */
export const buildComposerTokens = (
  draft: AgentChatComposerDraft,
  displays: SessionChipDisplays = NO_CHIP_DISPLAYS,
): ComposerToken[] =>
  draft.segments.map((segment): ComposerToken => {
    if (segment.kind === "text") {
      return { kind: "text", segmentId: segment.id, text: segment.text };
    }
    return chipFor(segment, displays);
  });

/** The catalogs that the composer can offer, from the runtime of the session. */
export type ComposerTriggerSupport = ReferenceTriggerSupport & {
  supportsSlashCommands: boolean;
  supportsSkillReferences: boolean;
  /** A composer with a workspace finds pull requests with `#`, with every runtime. */
  supportsPullRequestReferences: boolean;
};

/**
 * The trigger at the caret: `/` for commands, `@` for files and subagents, `$` for skills, and
 * `#` for pull requests.
 */
export type ComposerTrigger = {
  kind: "slash" | "reference" | "skill" | "pull_request";
  textSegmentId: string;
  query: string;
  rangeStart: number;
  rangeEnd: number;
};

/** Reads the trigger that the text before the caret of one text run starts. */
export const readComposerTrigger = (
  draft: AgentChatComposerDraft,
  textSegmentId: string,
  caretOffset: number,
  support: ComposerTriggerSupport,
): ComposerTrigger | null => {
  if (support.supportsSlashCommands) {
    const match = readSlashTriggerMatchForDraft(draft, textSegmentId, caretOffset);
    if (match) return { kind: "slash", textSegmentId, ...match };
  }
  const referenceMatch = readFileTriggerMatchForDraft(draft, textSegmentId, caretOffset);
  if (referenceMatch && isReferenceTriggerAvailable(support, referenceMatch.query)) {
    return { kind: "reference", textSegmentId, ...referenceMatch };
  }
  if (support.supportsSkillReferences) {
    const match = readSkillTriggerMatchForDraft(draft, textSegmentId, caretOffset);
    if (match) return { kind: "skill", textSegmentId, ...match };
  }
  if (support.supportsPullRequestReferences) {
    const match = readPullRequestTriggerMatchForDraft(draft, textSegmentId, caretOffset);
    if (match) return { kind: "pull_request", textSegmentId, ...match };
  }
  return null;
};

/** A suggestion that the composer can insert as a chip. */
export type ComposerSuggestion =
  | ModelMenuItem
  | { kind: "slash_command"; id: string; command: AgentSlashCommand }
  | { kind: "skill"; id: string; skill: AgentSkillReference }
  | { kind: "subagent"; id: string; subagent: AgentSubagentReference }
  | { kind: "file"; id: string; file: AgentFileSearchResult }
  | { kind: "pull_request"; id: string; pullRequest: PullRequestSearchItem }
  | { kind: "session"; id: string; entry: SessionDirectoryEntry };

export const isReferenceSuggestion = (
  suggestion: ComposerSuggestion,
): suggestion is Extract<ComposerSuggestion, { kind: ReferenceMenuItem["kind"] }> =>
  suggestion.kind === "session" ||
  suggestion.kind === "subagent" ||
  suggestion.kind === "model" ||
  suggestion.kind === "file";

export const toReferenceSuggestion = (item: ReferenceMenuItem): ComposerSuggestion => {
  switch (item.kind) {
    case "model":
    case "session":
      return item;
    case "subagent":
      return { kind: "subagent", id: item.id, subagent: item.subagent };
    case "file":
      return { kind: "file", id: item.id, file: item.result };
  }
};

/**
 * The text of a suggestion row, as the desktop menus: a title, a second line, and a description.
 * Slash commands also show their source.
 */
export type SuggestionText = {
  title: string;
  /** The skill or subagent label, or the file path. */
  subtitle: string | null;
  description: string | null;
  /** The source of a slash command, such as "command" or "skill". */
  source: string | null;
  accessibilityLabel: string;
};

export const suggestionText = (suggestion: ComposerSuggestion): SuggestionText => {
  switch (suggestion.kind) {
    case "model":
      return { ...modelMenuText(suggestion), source: null };
    case "slash_command":
      return {
        title: `/${suggestion.command.trigger}`,
        subtitle: suggestion.command.hints.join(" ") || null,
        description: suggestion.command.description ?? null,
        source: suggestion.command.source ?? null,
        accessibilityLabel: [
          `Command ${suggestion.command.trigger}`,
          ...suggestion.command.hints,
          suggestion.command.description,
        ]
          .filter(Boolean)
          .join(", "),
      };
    case "skill":
      return {
        title: `$${suggestion.skill.name}`,
        subtitle: skillLabel(suggestion.skill),
        description: suggestion.skill.description ?? null,
        source: null,
        accessibilityLabel: `Skill ${skillLabel(suggestion.skill)}`,
      };
    case "subagent":
      return {
        title: `@${suggestion.subagent.name}`,
        subtitle: subagentLabel(suggestion.subagent),
        description: suggestion.subagent.description ?? null,
        source: null,
        accessibilityLabel: `Subagent ${subagentLabel(suggestion.subagent)}`,
      };
    case "file":
      return {
        title: suggestion.file.name,
        subtitle: suggestion.file.path,
        description: null,
        source: null,
        accessibilityLabel: `File ${suggestion.file.path}`,
      };
    case "pull_request": {
      const state = PULL_REQUEST_STATE_LABELS[suggestion.pullRequest.state];
      return {
        title: pullRequestChipLabel(suggestion.pullRequest),
        subtitle: null,
        // The description shows two lines, so the user can tell similar pull requests apart.
        description: suggestion.pullRequest.title,
        source: state,
        accessibilityLabel: `Pull request ${suggestion.pullRequest.number}, ${state}: ${suggestion.pullRequest.title}`,
      };
    }
    case "session": {
      const menu = sessionDirectoryMenuItem(suggestion.entry);
      const kind = sessionDirectoryKindLabel(suggestion.entry);
      return {
        title: menu.title,
        subtitle: menu.subtitle,
        description: null,
        source: null,
        accessibilityLabel: suggestion.entry.inCurrentContext
          ? [menu.title, menu.subtitle].filter(Boolean).join(", ")
          : `${kind} ${suggestion.entry.displayName}`,
      };
    }
  }
};

/** The draft edit that replaces the trigger text with the chip of the suggestion. */
export const insertSuggestionEdit = (
  trigger: ComposerTrigger,
  suggestion: ComposerSuggestion,
): AgentChatComposerDraftEdit => {
  const range = {
    textSegmentId: trigger.textSegmentId,
    rangeStart: trigger.rangeStart,
    rangeEnd: trigger.rangeEnd,
  };
  switch (suggestion.kind) {
    case "slash_command":
      return { type: "insert_slash_command", ...range, command: suggestion.command };
    case "skill":
      return { type: "insert_skill_reference", ...range, skill: suggestion.skill };
    case "subagent":
    case "model":
    case "session":
      return referenceDraftEdit(suggestion, range);
    case "file":
      return referenceDraftEdit(
        { kind: "file", id: suggestion.id, result: suggestion.file },
        range,
      );
    case "pull_request": {
      const { number, title, url } = suggestion.pullRequest;
      return {
        type: "insert_pull_request_reference",
        ...range,
        pullRequest: { number, title, url },
      };
    }
  }
};
