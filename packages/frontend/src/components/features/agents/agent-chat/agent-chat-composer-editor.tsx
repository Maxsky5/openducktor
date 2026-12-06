import { pullRequestChipLabel } from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";
import { type AgentMessageSubmitMode, isGoalSlashCommand } from "@openducktor/contracts";
import {
  AGENT_CHAT_GOAL_CHIP_CLASS_NAME,
  AGENT_CHAT_GOAL_CHIP_LABEL,
  getAgentChatGoalIconMarkup,
} from "./agent-chat-goal-chip-markup";
import type {
  AgentFileSearchResult,
  AgentSkillReference,
  AgentSlashCommand,
  AgentSubagentReference,
} from "@openducktor/core";
import {
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  useEffect,
  useId,
  useLayoutEffect,
} from "react";
import { badgeVariants } from "@/components/ui/badge-variants";
import { mountFileTypeIconSprite } from "@/components/ui/file-type-icons";
import { cn } from "@/lib/utils";
import {
  type AgentChatComposerDraft,
  type AgentChatComposerFocusTarget,
  draftHasMeaningfulContent,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import {
  getComposerPopupOptionId,
  resolveAgentChatComposerReferenceMenuVisibility,
} from "./agent-chat-composer-menu-state";
import { ComposerChipTooltip, useComposerChipTooltip } from "./agent-chat-composer-chip-tooltip";
import { AgentChatComposerReferenceMenu } from "./agent-chat-composer-reference-menu";
import {
  readEditableTextContent,
  renderEditableTextContent,
} from "./agent-chat-composer-selection";
import { AgentChatComposerSkillMenu } from "./agent-chat-composer-skill-menu";
import { AgentChatComposerSlashMenu } from "./agent-chat-composer-slash-menu";
import type { AgentChatFileReferenceChipFile } from "./agent-chat-file-reference-chip";
import {
  AGENT_CHAT_FILE_REFERENCE_CHIP_BASE_CLASS_NAME,
  AGENT_CHAT_FILE_REFERENCE_CHIP_ICON_CLASS_NAME,
  AGENT_CHAT_FILE_REFERENCE_CHIP_LABEL_CLASS_NAME,
} from "./agent-chat-file-reference-chip-classnames";
import { getAgentChatFileReferenceIconMarkup } from "./agent-chat-file-reference-icon-markup";
import {
  AGENT_CHAT_SKILL_REFERENCE_CHIP_BASE_CLASS_NAME,
  AGENT_CHAT_SKILL_REFERENCE_CHIP_ICON_CLASS_NAME,
  AGENT_CHAT_SKILL_REFERENCE_CHIP_LABEL_CLASS_NAME,
  getAgentChatSkillReferenceIconMarkup,
} from "./agent-chat-skill-reference-chip-markup";
import {
  AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_BASE_CLASS_NAME,
  AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_ICON_CLASS_NAME,
  AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_LABEL_CLASS_NAME,
  getAgentChatSubagentReferenceIconMarkup,
} from "./agent-chat-subagent-reference-chip-markup";
import { ComposerTerminalExcerptPortalTooltip } from "./agent-chat-terminal-excerpt-chip";
import {
  AGENT_CHAT_TERMINAL_EXCERPT_CHIP_BASE_CLASS_NAME,
  AGENT_CHAT_TERMINAL_EXCERPT_CHIP_ICON_CLASS_NAME,
  AGENT_CHAT_TERMINAL_EXCERPT_CHIP_NAME_CLASS_NAME,
  AGENT_CHAT_TERMINAL_EXCERPT_CHIP_RANGE_CLASS_NAME,
  AGENT_CHAT_TERMINAL_EXCERPT_CHIP_REMOVE_CLASS_NAME,
  getAgentChatTerminalExcerptCloseIconMarkup,
  getAgentChatTerminalExcerptIconMarkup,
  useComposerTerminalExcerptHover,
} from "./agent-chat-terminal-excerpt-chip-markup";
import {
  formatTerminalExcerptName,
  formatTerminalExcerptRowRange,
  formatTerminalExcerptSource,
  type TerminalExcerpt,
} from "@openducktor/frontend-core/terminals/terminal-excerpt";
import { removeTerminalExcerptFromDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import type { AgentChatComposerPromptRecall } from "./agent-chat-prompt-recall";
import {
  AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_BASE_CLASS_NAME,
  AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_ICON_CLASS_NAME,
  AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_LABEL_CLASS_NAME,
  getAgentChatPullRequestReferenceIconMarkup,
} from "./agent-chat-pull-request-reference-chip-markup";
import {
  AgentChatComposerPullRequestMenu,
  usePullRequestMenuFocus,
} from "./agent-chat-composer-pull-request-menu";
import type { PullRequestReference } from "@openducktor/contracts";
import type { PullRequestPickerSource } from "@openducktor/frontend-core/sessions/composer/pull-request-picker";
import { useAgentChatComposerEditor } from "./use-agent-chat-composer-editor";

const escapeHtml = (value: string): string => {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
};

const buildComposerFileReferenceChipMarkup = (
  file: AgentChatFileReferenceChipFile,
  segmentId: string,
): string => {
  mountFileTypeIconSprite();
  return `<span contenteditable="false" data-chip-segment-id="${escapeHtml(segmentId)}" data-segment-id="${escapeHtml(segmentId)}" data-file-reference-path="${escapeHtml(file.path)}" data-chip-tooltip="${escapeHtml(file.path)}" class="${escapeHtml(
    cn(AGENT_CHAT_FILE_REFERENCE_CHIP_BASE_CLASS_NAME, "mr-2 max-w-full align-middle"),
  )}"><span class="${escapeHtml(AGENT_CHAT_FILE_REFERENCE_CHIP_ICON_CLASS_NAME)}">${getAgentChatFileReferenceIconMarkup(
    file.kind,
    file.path,
  )}</span><span class="${escapeHtml(AGENT_CHAT_FILE_REFERENCE_CHIP_LABEL_CLASS_NAME)}">${escapeHtml(
    file.name,
  )}</span></span>`;
};

const buildComposerSkillReferenceChipMarkup = (
  skill: AgentSkillReference,
  segmentId: string,
): string => {
  return `<span contenteditable="false" data-chip-segment-id="${escapeHtml(segmentId)}" data-segment-id="${escapeHtml(segmentId)}" data-skill-reference-name="${escapeHtml(skill.name)}" class="${escapeHtml(
    cn(AGENT_CHAT_SKILL_REFERENCE_CHIP_BASE_CLASS_NAME, "mx-0.5 mr-2 max-w-48 align-middle"),
  )}"><span class="${escapeHtml(AGENT_CHAT_SKILL_REFERENCE_CHIP_ICON_CLASS_NAME)}">${getAgentChatSkillReferenceIconMarkup()}</span><span class="${escapeHtml(AGENT_CHAT_SKILL_REFERENCE_CHIP_LABEL_CLASS_NAME)}">${escapeHtml(skill.name)}</span></span>`;
};

const buildComposerSubagentReferenceChipMarkup = (
  subagent: AgentSubagentReference,
  segmentId: string,
): string => {
  return `<span contenteditable="false" data-chip-segment-id="${escapeHtml(segmentId)}" data-segment-id="${escapeHtml(segmentId)}" data-subagent-reference-name="${escapeHtml(subagent.name)}" class="${escapeHtml(
    cn(AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_BASE_CLASS_NAME, "mx-0.5 mr-2 max-w-48 align-middle"),
  )}"><span class="${escapeHtml(AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_ICON_CLASS_NAME)}">${getAgentChatSubagentReferenceIconMarkup()}</span><span class="${escapeHtml(AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_LABEL_CLASS_NAME)}">${escapeHtml(subagent.name)}</span></span>`;
};

const buildComposerTerminalExcerptChipMarkup = (
  excerpt: TerminalExcerpt,
  segmentId: string,
): string => {
  const name = formatTerminalExcerptName(excerpt.terminalName);
  const range = formatTerminalExcerptRowRange(excerpt.firstRow, excerpt.lastRow);
  const source = formatTerminalExcerptSource(excerpt);
  return `<span contenteditable="false" data-chip-segment-id="${escapeHtml(segmentId)}" data-segment-id="${escapeHtml(segmentId)}" data-terminal-excerpt-segment-id="${escapeHtml(segmentId)}" data-testid="terminal-excerpt-chip" aria-label="Terminal output: ${escapeHtml(source)}" class="${escapeHtml(
    cn(AGENT_CHAT_TERMINAL_EXCERPT_CHIP_BASE_CLASS_NAME, "mx-0.5 mr-2 align-middle"),
  )}"><span class="${escapeHtml(AGENT_CHAT_TERMINAL_EXCERPT_CHIP_ICON_CLASS_NAME)}">${getAgentChatTerminalExcerptIconMarkup()}</span><span class="${escapeHtml(AGENT_CHAT_TERMINAL_EXCERPT_CHIP_NAME_CLASS_NAME)}">${escapeHtml(name)}</span><span class="${escapeHtml(AGENT_CHAT_TERMINAL_EXCERPT_CHIP_RANGE_CLASS_NAME)}">${escapeHtml(range)}</span><button type="button" data-terminal-excerpt-remove-id="${escapeHtml(segmentId)}" aria-label="Remove terminal excerpt from ${escapeHtml(source)}" class="${escapeHtml(AGENT_CHAT_TERMINAL_EXCERPT_CHIP_REMOVE_CLASS_NAME)}">${getAgentChatTerminalExcerptCloseIconMarkup()}</button></span>`;
};

const buildComposerPullRequestReferenceChipMarkup = (
  pullRequest: PullRequestReference,
  segmentId: string,
): string => {
  return `<span contenteditable="false" data-chip-segment-id="${escapeHtml(segmentId)}" data-segment-id="${escapeHtml(segmentId)}" data-pull-request-url="${escapeHtml(pullRequest.url)}" data-chip-tooltip="${escapeHtml(pullRequest.title)}" class="${escapeHtml(
    cn(AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_BASE_CLASS_NAME, "mx-0.5 mr-2 max-w-48 align-middle"),
  )}"><span class="${escapeHtml(AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_ICON_CLASS_NAME)}">${getAgentChatPullRequestReferenceIconMarkup()}</span><span class="${escapeHtml(AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_LABEL_CLASS_NAME)}">${escapeHtml(pullRequestChipLabel(pullRequest))}</span></span>`;
};

const COMPOSER_TEXT_SEGMENT_BASE_CLASS_NAME =
  "whitespace-pre-wrap break-words align-middle leading-6 outline-none";
const COMPOSER_TEXT_SEGMENT_TRAILING_LINE_CLASS_NAME =
  "after:inline-block after:h-6 after:w-px after:align-bottom after:content-['']";
type AgentChatComposerSegments = AgentChatComposerDraft["segments"];
type AgentChatComposerSegment = AgentChatComposerSegments[number];
type AgentChatComposerTextSegment = Extract<AgentChatComposerSegment, { kind: "text" }>;
type ActiveComposerPopup = {
  listboxId: string;
  activeOptionId?: string;
};

const buildActiveComposerPopup = (
  listboxId: string,
  activeIndex: number,
  itemCount: number,
): ActiveComposerPopup => {
  if (activeIndex < 0 || activeIndex >= itemCount) {
    return { listboxId };
  }

  return {
    listboxId,
    activeOptionId: getComposerPopupOptionId(listboxId, activeIndex),
  };
};

const isChipSegment = (segment: AgentChatComposerSegment | undefined): boolean => {
  return segment !== undefined && segment.kind !== "text";
};

const isEmptyTextSegmentAdjacentToChip = (
  segment: AgentChatComposerTextSegment,
  segments: AgentChatComposerSegments,
  index: number,
): boolean => {
  return (
    segment.text.length === 0 &&
    (isChipSegment(segments[index - 1]) || isChipSegment(segments[index + 1]))
  );
};

const isReferenceChipSegment = (segment: AgentChatComposerSegment | undefined): boolean => {
  return (
    segment?.kind === "file_reference" ||
    segment?.kind === "skill_mention" ||
    segment?.kind === "subagent_reference" ||
    segment?.kind === "terminal_excerpt" ||
    segment?.kind === "pull_request_reference"
  );
};

const shouldSuppressEmptyTextSegmentContent = (
  segment: AgentChatComposerTextSegment,
  segments: AgentChatComposerSegments,
  index: number,
): boolean => {
  return (
    isEmptyTextSegmentAdjacentToChip(segment, segments, index) &&
    !isReferenceChipSegment(segments[index + 1])
  );
};

const renderTextSegmentContent = (
  segment: AgentChatComposerTextSegment,
  segments: AgentChatComposerSegments,
  index: number,
): string => {
  return shouldSuppressEmptyTextSegmentContent(segment, segments, index)
    ? ""
    : renderEditableTextContent(segment.text);
};

const buildComposerContentMarkup = (segments: AgentChatComposerSegments): string => {
  return segments
    .map((segment, index) => {
      if (segment.kind === "file_reference") {
        return buildComposerFileReferenceChipMarkup(segment.file, segment.id);
      }

      if (segment.kind === "skill_mention") {
        return buildComposerSkillReferenceChipMarkup(segment.skill, segment.id);
      }

      if (segment.kind === "subagent_reference") {
        return buildComposerSubagentReferenceChipMarkup(segment.subagent, segment.id);
      }

      if (segment.kind === "terminal_excerpt") {
        return buildComposerTerminalExcerptChipMarkup(segment.excerpt, segment.id);
      }

      if (segment.kind === "pull_request_reference") {
        return buildComposerPullRequestReferenceChipMarkup(segment.pullRequest, segment.id);
      }

      if (segment.kind === "slash_command" && isGoalSlashCommand(segment.command)) {
        return `<span contenteditable="false" data-chip-segment-id="${escapeHtml(segment.id)}" data-segment-id="${escapeHtml(segment.id)}" data-slash-command-id="${escapeHtml(segment.command.id)}" class="${escapeHtml(
          cn(AGENT_CHAT_GOAL_CHIP_CLASS_NAME, "mx-0.5 mr-2"),
        )}"><span class="inline-flex shrink-0">${getAgentChatGoalIconMarkup()}</span><span>${escapeHtml(AGENT_CHAT_GOAL_CHIP_LABEL)}</span></span>`;
      }

      if (segment.kind === "slash_command") {
        return `<span contenteditable="false" data-chip-segment-id="${escapeHtml(segment.id)}" data-segment-id="${escapeHtml(segment.id)}" data-slash-command-id="${escapeHtml(segment.command.id)}" class="${escapeHtml(
          cn(
            badgeVariants({ variant: "secondary" }),
            "mx-0.5 mr-2 inline-flex h-6 bg-yellow-300 dark:bg-yellow-500/(--chip-fill) dark:text-yellow-200 items-center rounded-full px-2.5 text-xs font-medium align-middle",
          ),
        )}">/${escapeHtml(segment.command.trigger)}</span>`;
      }

      const className = readExpectedTextSegmentClassName(segments, index);
      const textContent = renderTextSegmentContent(segment, segments, index);

      return `<span data-segment-id="${escapeHtml(segment.id)}" data-text-segment-id="${escapeHtml(segment.id)}" class="${escapeHtml(className)}">${escapeHtml(
        textContent,
      )}</span>`;
    })
    .join("");
};

const readExpectedTextSegmentClassName = (
  segments: AgentChatComposerSegments,
  index: number,
): string => {
  const segment = segments[index];
  if (segment?.kind !== "text") {
    throw new Error("Expected composer text segment when reading class name.");
  }

  const segmentText = segment.text.trim();
  const hasTrailingBlankLine = segment.text.endsWith("\n");
  const isEmptyAdjacentToChip =
    segmentText.length === 0 &&
    !hasTrailingBlankLine &&
    (segments[index - 1]?.kind !== "text" || segments[index + 1]?.kind !== "text");
  return cn(
    COMPOSER_TEXT_SEGMENT_BASE_CLASS_NAME,
    isEmptyAdjacentToChip ? "inline-block min-w-[1px]" : "inline",
    hasTrailingBlankLine && COMPOSER_TEXT_SEGMENT_TRAILING_LINE_CLASS_NAME,
  );
};

const syncComposerDomInPlace = (
  root: HTMLDivElement,
  segments: AgentChatComposerSegments,
): boolean => {
  const domNodes = Array.from(root.childNodes).filter(
    (node) => !(node instanceof Text && (node.textContent ?? "").length === 0),
  );
  const renderableSegments = segments.map((segment, draftIndex) => ({ segment, draftIndex }));

  return (
    domNodes.length === renderableSegments.length &&
    renderableSegments.every(({ segment, draftIndex }, index) => {
      const node = domNodes[index];
      if (!(node instanceof HTMLElement)) {
        return false;
      }

      if (segment.kind === "text") {
        const expectedClassName = readExpectedTextSegmentClassName(segments, draftIndex);

        if (node.className !== expectedClassName) {
          node.className = expectedClassName;
        }

        if (
          shouldSuppressEmptyTextSegmentContent(segment, segments, draftIndex) &&
          ((node.textContent ?? "").length > 0 || node.childNodes.length > 0)
        ) {
          return false;
        }

        return (
          node.dataset.textSegmentId === segment.id &&
          readEditableTextContent(node) === segment.text &&
          node.className === expectedClassName
        );
      }

      if (segment.kind === "slash_command") {
        // A DOM that does not match is rebuilt, which moves the visible caret to the line start.
        return (
          node.dataset.chipSegmentId === segment.id &&
          node.dataset.slashCommandId === segment.command.id
        );
      }

      if (segment.kind === "skill_mention") {
        return (
          node.dataset.chipSegmentId === segment.id &&
          node.dataset.skillReferenceName === segment.skill.name &&
          node.textContent === segment.skill.name
        );
      }

      if (segment.kind === "subagent_reference") {
        return (
          node.dataset.chipSegmentId === segment.id &&
          node.dataset.subagentReferenceName === segment.subagent.name &&
          node.textContent === segment.subagent.name
        );
      }

      if (segment.kind === "terminal_excerpt") {
        return (
          node.dataset.chipSegmentId === segment.id &&
          node.dataset.terminalExcerptSegmentId === segment.id
        );
      }

      if (segment.kind === "pull_request_reference") {
        return (
          node.dataset.chipSegmentId === segment.id &&
          node.dataset.pullRequestUrl === segment.pullRequest.url
        );
      }

      return (
        node.dataset.chipSegmentId === segment.id &&
        node.dataset.fileReferencePath === segment.file.path &&
        (node.textContent ?? "").includes(segment.file.name)
      );
    })
  );
};

const isClickPastLastComposerChild = (
  target: EventTarget | null,
  currentTarget: HTMLDivElement,
  clientX: number,
  clientY: number,
): boolean => {
  if (target !== currentTarget) {
    return false;
  }

  let lastRect: DOMRect | null = null;
  for (let index = currentTarget.children.length - 1; index >= 0; index -= 1) {
    const child = currentTarget.children[index];
    if (!(child instanceof HTMLElement)) continue;
    const isEmptyTrailingText =
      Boolean(child.dataset.textSegmentId) && readEditableTextContent(child).length === 0;
    if (isEmptyTrailingText) continue;

    const rect = child.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    if (!lastRect) {
      lastRect = rect;
      if (clientY >= rect.bottom || (clientY >= rect.top && clientX >= rect.right)) {
        return true;
      }
      if (clientX < rect.right) {
        return false;
      }
      continue;
    }
    if (rect.top < lastRect.top) {
      return false;
    }
  }

  return lastRect !== null && clientX >= lastRect.right;
};

const resolveChipClickFocusTarget = (
  target: EventTarget | null,
  currentTarget: HTMLDivElement,
  clientX: number,
): { segmentId: string; offset: number } | null => {
  if (!(target instanceof HTMLElement)) {
    return null;
  }
  if (target.closest('button,a,input,textarea,select,[role="button"]')) {
    return null;
  }
  const chip = target.closest<HTMLElement>("[data-chip-segment-id]");
  if (!chip || !currentTarget.contains(chip)) {
    return null;
  }
  const rect = chip.getBoundingClientRect();
  const placeAfter = rect.width === 0 || clientX >= rect.left + rect.width / 2;
  const adjacent = placeAfter ? chip.nextElementSibling : chip.previousElementSibling;
  if (!(adjacent instanceof HTMLElement) || !adjacent.dataset.textSegmentId) {
    return null;
  }
  return {
    segmentId: adjacent.dataset.textSegmentId,
    offset: placeAfter ? 0 : readEditableTextContent(adjacent).length,
  };
};

const shouldRedirectShellClickToComposer = (
  target: EventTarget | null,
  currentTarget: HTMLDivElement,
): boolean => {
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  if (!currentTarget.contains(target)) {
    return false;
  }

  if (
    target.closest(
      '[contenteditable="true"],[data-chip-segment-id],button,a,input,textarea,select,[role="button"]',
    )
  ) {
    return false;
  }

  return true;
};

const handleComposerMouseDownCapture = (
  event: ReactMouseEvent<HTMLDivElement>,
  disabled: boolean,
  focusTextSegmentAt: (segmentId: string, offset: number) => void,
  focusLastTextSegment: () => void,
): void => {
  if (disabled) return;
  if (readTerminalExcerptRemoveId(event.target)) {
    event.preventDefault();
    return;
  }
  const chipTarget = resolveChipClickFocusTarget(event.target, event.currentTarget, event.clientX);
  if (chipTarget) {
    event.preventDefault();
    focusTextSegmentAt(chipTarget.segmentId, chipTarget.offset);
    return;
  }
  if (
    isClickPastLastComposerChild(event.target, event.currentTarget, event.clientX, event.clientY) ||
    shouldRedirectShellClickToComposer(event.target, event.currentTarget)
  ) {
    event.preventDefault();
    focusLastTextSegment();
  }
};

/** The command, reference, and file catalogs that an editor reads. */
export type AgentChatComposerEditorCatalog = {
  supportsSlashCommands: boolean;
  supportsFileSearch: boolean;
  supportsSkillReferences: boolean;
  supportsSubagentReferences: boolean;
  slashCommands: AgentSlashCommand[];
  slashCommandsError: string | null;
  isSlashCommandsLoading: boolean;
  skills: AgentSkillReference[];
  skillsError: string | null;
  isSkillsLoading: boolean;
  subagents: AgentSubagentReference[];
  subagentsError: string | null;
  isSubagentsLoading: boolean;
  retrySlashCommands: (() => void) | null;
  retrySkills: (() => void) | null;
  retrySubagents: (() => void) | null;
  onCatalogMenuOpen: () => void;
  searchFiles: (query: string) => Promise<AgentFileSearchResult[]>;
  /** Where `#` finds pull requests. Every runtime can take them, because they go as text. */
  pullRequestSource: PullRequestPickerSource | null;
};

type AgentChatComposerEditorProps = {
  title?: string | undefined;
  draft: AgentChatComposerDraft;
  onDraftChange: (draft: AgentChatComposerDraft) => void;
  onAddFiles: (files: File[]) => void;
  placeholder: string;
  disabled: boolean;
  editorRef: React.RefObject<HTMLDivElement | null>;
  selectionMemoryRef?: React.RefObject<AgentChatComposerFocusTarget | null> | undefined;
  onEditorInput: () => void;
  primaryMode?: AgentMessageSubmitMode;
  onSend: (mode: AgentMessageSubmitMode) => void;
  catalog: AgentChatComposerEditorCatalog;
  promptRecall?: AgentChatComposerPromptRecall | undefined;
};

const retryWhenErrored = (error: string | null, retry: (() => void) | null): (() => void) | null =>
  error === null ? null : retry;

const useCatalogMenuOpenEffect = (
  menuVisibility: readonly boolean[],
  onCatalogMenuOpen: () => void,
): void => {
  const isCatalogMenuVisible = menuVisibility.some(Boolean);
  useEffect(() => {
    if (isCatalogMenuVisible) {
      onCatalogMenuOpen();
    }
  }, [isCatalogMenuVisible, onCatalogMenuOpen]);
};

const resolveActiveComposerPopup = ({
  isReferenceMenuVisible,
  referenceListboxId,
  activeReferenceIndex,
  referenceMenuItemCount,
  showSlashMenu,
  slashListboxId,
  activeSlashIndex,
  filteredSlashCommandCount,
  showSkillMenu,
  skillListboxId,
  activeSkillIndex,
  filteredSkillCount,
  showPullRequestMenu,
  pullRequestListboxId,
  activePullRequestIndex,
  pullRequestItemCount,
}: {
  isReferenceMenuVisible: boolean;
  referenceListboxId: string;
  activeReferenceIndex: number;
  referenceMenuItemCount: number;
  showSlashMenu: boolean;
  slashListboxId: string;
  activeSlashIndex: number;
  filteredSlashCommandCount: number;
  showSkillMenu: boolean;
  skillListboxId: string;
  activeSkillIndex: number;
  filteredSkillCount: number;
  showPullRequestMenu: boolean;
  pullRequestListboxId: string;
  activePullRequestIndex: number;
  pullRequestItemCount: number;
}): ActiveComposerPopup | null => {
  if (showPullRequestMenu) {
    return buildActiveComposerPopup(
      pullRequestListboxId,
      activePullRequestIndex,
      pullRequestItemCount,
    );
  }
  if (isReferenceMenuVisible) {
    return buildActiveComposerPopup(
      referenceListboxId,
      activeReferenceIndex,
      referenceMenuItemCount,
    );
  }
  if (showSlashMenu) {
    return buildActiveComposerPopup(slashListboxId, activeSlashIndex, filteredSlashCommandCount);
  }
  if (showSkillMenu) {
    return buildActiveComposerPopup(skillListboxId, activeSkillIndex, filteredSkillCount);
  }
  return null;
};

const readTerminalExcerptRemoveId = (target: EventTarget | null): string | null => {
  if (!(target instanceof Element)) return null;
  return (
    target.closest<HTMLElement>("[data-terminal-excerpt-remove-id]")?.dataset
      .terminalExcerptRemoveId ?? null
  );
};

/**
 * The hover tooltips of the composer chips: the title or path tooltip of a chip, and the output
 * preview of a terminal excerpt.
 */
const useComposerChipHover = (draft: AgentChatComposerDraft) => {
  const chipTooltip = useComposerChipTooltip();
  const terminalExcerptHover = useComposerTerminalExcerptHover(draft);
  return {
    chipTooltip,
    terminalExcerptHover,
    onMouseOver: (event: ReactMouseEvent<HTMLDivElement>): void => {
      terminalExcerptHover.handleChipMouseOver(event.target);
      chipTooltip.onMouseOver(event);
    },
    onMouseOut: (event: ReactMouseEvent<HTMLDivElement>): void => {
      terminalExcerptHover.handleChipMouseOut(event.target, event.relatedTarget);
      chipTooltip.onMouseOut(event);
    },
    hide: (): void => {
      chipTooltip.hide();
      terminalExcerptHover.clearTooltip();
    },
  };
};

function ComposerChipHoverTooltips({
  hover,
}: {
  hover: ReturnType<typeof useComposerChipHover>;
}): ReactElement {
  const { chipTooltip, terminalExcerptHover } = hover;
  return (
    <>
      {chipTooltip.tooltip ? <ComposerChipTooltip tooltip={chipTooltip.tooltip} /> : null}
      {terminalExcerptHover.tooltip ? (
        <ComposerTerminalExcerptPortalTooltip
          tooltip={terminalExcerptHover.tooltip}
          previewRef={terminalExcerptHover.previewRef}
          onMouseEnter={terminalExcerptHover.handlePreviewMouseEnter}
          onMouseLeave={terminalExcerptHover.handlePreviewMouseLeave}
        />
      ) : null}
    </>
  );
}

/** A click on the remove button of a terminal excerpt chip removes the chip; other clicks go on. */
const removeClickedTerminalExcerpt = (
  event: ReactMouseEvent<HTMLDivElement>,
  {
    disabled,
    draft,
    onDraftChange,
    onRemoved,
  }: {
    disabled: boolean;
    draft: AgentChatComposerDraft;
    onDraftChange: (draft: AgentChatComposerDraft) => void;
    onRemoved: () => void;
  },
): boolean => {
  const removeSegmentId = readTerminalExcerptRemoveId(event.target);
  if (disabled || !removeSegmentId) return false;
  event.preventDefault();
  event.stopPropagation();
  onDraftChange(removeTerminalExcerptFromDraft(draft, removeSegmentId));
  onRemoved();
  return true;
};

export function AgentChatComposerEditor({
  title,
  draft,
  onDraftChange,
  onAddFiles,
  placeholder,
  disabled,
  editorRef,
  selectionMemoryRef,
  onEditorInput,
  primaryMode = "default",
  onSend,
  catalog,
  promptRecall,
}: AgentChatComposerEditorProps): ReactElement {
  const {
    supportsSlashCommands,
    supportsFileSearch,
    supportsSkillReferences,
    supportsSubagentReferences,
    slashCommands,
    slashCommandsError,
    isSlashCommandsLoading,
    skills,
    skillsError,
    isSkillsLoading,
    subagents,
    subagentsError,
    isSubagentsLoading,
    retrySlashCommands,
    retrySkills,
    retrySubagents,
    onCatalogMenuOpen,
    searchFiles,
    pullRequestSource,
  } = catalog;
  const referenceListboxId = useId();
  const slashListboxId = useId();
  const skillListboxId = useId();
  const pullRequestListboxId = useId();
  const chipHover = useComposerChipHover(draft);
  const draftSegments = draft.segments;

  // Sync the editor DOM before pending focus runs so caret placement hits the new segments immediately.
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) {
      return;
    }
    if (!syncComposerDomInPlace(editor, draftSegments)) {
      editor.innerHTML = buildComposerContentMarkup(draftSegments);
    }
    onEditorInput();
  }, [draftSegments, editorRef, onEditorInput]);

  const {
    filteredSlashCommands,
    activeSlashIndex,
    filteredSkills,
    activeSkillIndex,
    referenceMenuItems,
    showSlashMenu,
    showSkillMenu,
    activeReferenceIndex,
    showReferenceMenu,
    fileSearchError,
    isFileSearchPending,
    isFileSearchLoading,
    pullRequestPicker,
    activePullRequestIndex,
    closePullRequestMenu,
    dismissPullRequestMenu,
    focusLastTextSegment,
    focusTextSegmentAt,
    selectPullRequest,
    selectSlashCommand,
    selectSkillReference,
    selectSubagentReference,
    selectFileSearchResult,
    handleEditorInput,
    handleEditorBeforeInput,
    handleEditorPaste,
    handleEditorFocus,
    handleEditorClick,
    handleEditorKeyUp,
    handleEditorKeyDown,
  } = useAgentChatComposerEditor({
    draft,
    onDraftChange,
    onAddFiles,
    editorRef,
    selectionMemoryRef,
    disabled,
    onEditorInput,
    primaryMode,
    onSend,
    supportsSlashCommands,
    supportsFileSearch,
    supportsSkillReferences,
    supportsSubagentReferences,
    slashCommands,
    skills,
    subagents,
    searchFiles,
    pullRequestSource,
    promptRecall,
  });
  const pullRequestFocus = usePullRequestMenuFocus(editorRef, {
    close: closePullRequestMenu,
    dismiss: dismissPullRequestMenu,
  });
  const visiblePullRequestPicker =
    pullRequestPicker !== null && pullRequestPicker.kind !== "pending" ? pullRequestPicker : null;
  const isReferenceMenuVisible =
    showReferenceMenu &&
    resolveAgentChatComposerReferenceMenuVisibility({
      itemCount: referenceMenuItems.length,
      fileSearchError,
      isFileSearchPending,
      isFileSearchLoading,
      subagentsError,
      isSubagentsLoading,
    }).shouldRenderMenu;
  // Opening a catalog menu is the next consumer action. Fetch the combined
  // catalog when the cached entry is stale; a fresh entry is reused.
  useCatalogMenuOpenEffect([showSlashMenu, showSkillMenu, showReferenceMenu], onCatalogMenuOpen);

  const activePopup = resolveActiveComposerPopup({
    isReferenceMenuVisible,
    referenceListboxId,
    activeReferenceIndex,
    referenceMenuItemCount: referenceMenuItems.length,
    showSlashMenu,
    slashListboxId,
    activeSlashIndex,
    filteredSlashCommandCount: filteredSlashCommands.length,
    showSkillMenu,
    skillListboxId,
    activeSkillIndex,
    filteredSkillCount: filteredSkills.length,
    showPullRequestMenu: visiblePullRequestPicker !== null,
    pullRequestListboxId,
    activePullRequestIndex,
    pullRequestItemCount:
      visiblePullRequestPicker?.kind === "results" ? visiblePullRequestPicker.items.length : 0,
  });

  return (
    <div className="relative">
      <ComposerChipHoverTooltips hover={chipHover} />
      {showReferenceMenu ? (
        <AgentChatComposerReferenceMenu
          listboxId={referenceListboxId}
          items={referenceMenuItems}
          activeIndex={activeReferenceIndex}
          fileSearchError={fileSearchError}
          isFileSearchPending={isFileSearchPending}
          isFileSearchLoading={isFileSearchLoading}
          supportsSubagentReferences={supportsSubagentReferences}
          subagentsError={subagentsError}
          isSubagentsLoading={isSubagentsLoading}
          onRetrySubagents={retryWhenErrored(subagentsError, retrySubagents)}
          onSelectFile={selectFileSearchResult}
          onSelectSubagent={selectSubagentReference}
        />
      ) : null}
      {showSlashMenu ? (
        <AgentChatComposerSlashMenu
          listboxId={slashListboxId}
          commands={filteredSlashCommands}
          activeIndex={activeSlashIndex}
          slashCommandsError={slashCommandsError}
          isSlashCommandsLoading={isSlashCommandsLoading}
          onRetry={retryWhenErrored(slashCommandsError, retrySlashCommands)}
          onSelectCommand={selectSlashCommand}
        />
      ) : null}
      {visiblePullRequestPicker && pullRequestSource ? (
        <AgentChatComposerPullRequestMenu
          listboxId={pullRequestListboxId}
          picker={visiblePullRequestPicker}
          activeIndex={activePullRequestIndex}
          repositoryPath={pullRequestSource.workspace.repoPath}
          onSelect={selectPullRequest}
          menuRef={pullRequestFocus.menuRef}
          onMenuBlur={pullRequestFocus.onMenuBlur}
          onMenuEscape={pullRequestFocus.onMenuEscape}
        />
      ) : null}
      {showSkillMenu ? (
        <AgentChatComposerSkillMenu
          listboxId={skillListboxId}
          skills={filteredSkills}
          activeIndex={activeSkillIndex}
          skillsError={skillsError}
          isSkillsLoading={isSkillsLoading}
          onRetry={retryWhenErrored(skillsError, retrySkills)}
          onSelectSkill={selectSkillReference}
        />
      ) : null}
      {!draftHasMeaningfulContent(draft) ? (
        // An empty draft keeps a one-line editor, so the placeholder stays on one line.
        <div className="pointer-events-none absolute inset-x-3 top-2.5 truncate text-[15px] leading-6 text-muted-foreground">
          {placeholder}
        </div>
      ) : null}
      {/* The editing host holds only draft content, so text typed after a select-all stays in the draft. */}
      <div
        ref={editorRef}
        data-composer-editor
        title={title}
        data-composer-content-root
        role="combobox"
        aria-label="Message composer"
        aria-expanded={activePopup !== null}
        aria-controls={activePopup?.listboxId}
        aria-autocomplete="list"
        aria-activedescendant={activePopup?.activeOptionId}
        tabIndex={disabled ? -1 : 0}
        contentEditable={!disabled}
        suppressContentEditableWarning
        spellCheck={false}
        className={cn(
          "relative z-10 min-h-11 max-h-[220px] overflow-y-auto whitespace-pre-wrap break-words px-3 py-2.5 text-[15px] leading-6 outline-none",
          !draftHasMeaningfulContent(draft) &&
            "selection:bg-transparent [&_*::selection]:bg-transparent",
          disabled ? "cursor-not-allowed opacity-60" : "cursor-text",
        )}
        aria-disabled={disabled}
        onBeforeInput={handleEditorBeforeInput}
        onPaste={handleEditorPaste}
        onInput={(event) => handleEditorInput(event.currentTarget)}
        onFocus={handleEditorFocus}
        onClick={(event) => {
          const removed = removeClickedTerminalExcerpt(event, {
            disabled,
            draft,
            onDraftChange,
            onRemoved: () => {
              chipHover.terminalExcerptHover.clearTooltip();
              onEditorInput();
            },
          });
          if (!removed) handleEditorClick(event);
        }}
        onKeyUp={handleEditorKeyUp}
        onKeyDown={handleEditorKeyDown}
        onMouseOver={chipHover.onMouseOver}
        onMouseOut={chipHover.onMouseOut}
        onBlur={(event) => {
          chipHover.hide();
          pullRequestFocus.onEditorBlur(event);
        }}
        onMouseDownCapture={(event) => {
          handleComposerMouseDownCapture(event, disabled, focusTextSegmentAt, focusLastTextSegment);
        }}
      />
    </div>
  );
}
