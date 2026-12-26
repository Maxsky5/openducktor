import { type AgentMessageSubmitMode, isGoalSlashCommand } from "@openducktor/contracts";
import {
  type ComposerSessionMentionSource,
  NO_SESSION_MENTIONS,
  useComposerSessionMentions,
} from "./agent-chat-composer-session-mentions";
import { MODEL_UNAVAILABLE_GUIDANCE } from "@openducktor/frontend-core/sessions/composer/model-mentions";
import type { SessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import { sessionChipDisplayOf } from "@openducktor/frontend-core/sessions/session-directory-presentation";
import {
  buildComposerModelChipMarkup,
  buildComposerFileReferenceChipMarkup,
  buildComposerPullRequestReferenceChipMarkup,
  buildComposerSessionMentionChipMarkup,
  buildComposerSkillReferenceChipMarkup,
  buildComposerSubagentReferenceChipMarkup,
  buildComposerTerminalExcerptChipMarkup,
  escapeHtml,
  readSessionMentionOpenId,
  sessionChipShownKey,
} from "./agent-chat-composer-chip-markup";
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
import type { ComposerPredictionModel } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import { cn } from "@/lib/utils";
import {
  type AgentChatComposerDraft,
  type AgentChatComposerFocusTarget,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import {
  draftHasMeaningfulContent,
  needsSpaceAfterReference,
  needsSpaceBeforeReference,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import {
  getComposerPopupOptionId,
  resolveAgentChatComposerReferenceMenuVisibility,
} from "./agent-chat-composer-menu-state";
import { ComposerChipTooltip, useComposerChipTooltip } from "./agent-chat-composer-chip-tooltip";
import { ComposerEditorCell, ComposerPlaceholder } from "./agent-chat-composer-placeholder";
import { AgentChatComposerReferenceMenu } from "./agent-chat-composer-reference-menu";
import {
  readEditableTextContent,
  renderEditableTextContent,
} from "./agent-chat-composer-selection";
import { AgentChatComposerSkillMenu } from "./agent-chat-composer-skill-menu";
import { AgentChatComposerSlashMenu } from "./agent-chat-composer-slash-menu";
import { ComposerTerminalExcerptPortalTooltip } from "./agent-chat-terminal-excerpt-chip";
import { useComposerTerminalExcerptHover } from "./agent-chat-terminal-excerpt-chip-markup";
import type { AgentChatComposerPromptRecall } from "./agent-chat-prompt-recall";
import {
  AgentChatComposerPullRequestMenu,
  usePullRequestMenuFocus,
} from "./agent-chat-composer-pull-request-menu";
import type { PullRequestPickerSource } from "@openducktor/frontend-core/sessions/composer/pull-request-picker";
import { useAgentChatComposerEditor } from "./use-agent-chat-composer-editor";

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
    segment?.kind === "model_mention" ||
    segment?.kind === "pull_request_reference" ||
    segment?.kind === "session_mention"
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

/** What the editor needs to draw a session chip: its title and availability, and its icon. */
type ComposerSessionChips = Pick<ComposerSessionMentionSource, "chipDisplays" | "iconOf">;

const buildComposerContentMarkup = (
  segments: AgentChatComposerSegments,
  { chipDisplays, iconOf }: ComposerSessionChips,
): string => {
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

      if (segment.kind === "model_mention")
        return buildComposerModelChipMarkup(segment.target, segment.id, chipDisplays[segment.id]);
      if (segment.kind === "pull_request_reference") {
        return buildComposerPullRequestReferenceChipMarkup(segment.pullRequest, segment.id);
      }

      if (segment.kind === "session_mention") {
        return buildComposerSessionMentionChipMarkup(
          segment.session,
          iconOf(segment.session),
          sessionChipDisplayOf(segment, chipDisplays),
          segment.id,
        );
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

  const followsModel = segments[index - 1]?.kind === "model_mention";
  const precedesModel = segments[index + 1]?.kind === "model_mention";
  const segmentText = segment.text.trim();
  const hasTrailingBlankLine = segment.text.endsWith("\n");
  const isEmptyAdjacentToChip =
    segmentText.length === 0 &&
    !hasTrailingBlankLine &&
    (segments[index - 1]?.kind !== "text" || segments[index + 1]?.kind !== "text");
  return cn(
    COMPOSER_TEXT_SEGMENT_BASE_CLASS_NAME,
    isEmptyAdjacentToChip ? "inline-block min-w-[1px]" : "inline",
    followsModel &&
      needsSpaceAfterReference(segment.text) &&
      "before:whitespace-normal before:content-['_']",
    precedesModel &&
      needsSpaceBeforeReference(segment.text) &&
      "after:whitespace-normal after:content-['_']",
    followsModel && precedesModel && !segment.text && "min-w-1",
    hasTrailingBlankLine && COMPOSER_TEXT_SEGMENT_TRAILING_LINE_CLASS_NAME,
  );
};

const syncComposerDomInPlace = (
  root: HTMLDivElement,
  segments: AgentChatComposerSegments,
  { chipDisplays, iconOf }: ComposerSessionChips,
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

      if (segment.kind === "model_mention") {
        if (node.dataset.modelMention !== segment.id) return false;
        const display = chipDisplays[segment.id];
        if (
          node.dataset.modelLabel !== display?.label ||
          (node.dataset.modelUnavailable === "true") !== !!display?.unavailable
        ) {
          node.outerHTML = buildComposerModelChipMarkup(segment.target, segment.id, display);
        }
        return true;
      }
      if (segment.kind === "pull_request_reference") {
        return (
          node.dataset.chipSegmentId === segment.id &&
          node.dataset.pullRequestUrl === segment.pullRequest.url
        );
      }

      if (segment.kind === "session_mention") {
        return (
          node.dataset.chipSegmentId === segment.id &&
          node.dataset.sessionMentionSegmentId === segment.id &&
          node.dataset.sessionMentionShown ===
            sessionChipShownKey(
              sessionChipDisplayOf(segment, chipDisplays),
              iconOf(segment.session).key,
            )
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
  if (!(target instanceof Element)) {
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
  if (readTerminalExcerptRemoveId(event.target) || readSessionMentionOpenId(event.target)) {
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
  isMcpPromptsLoading: boolean;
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
  sessionMentionScope: SessionMentionScope | null;
};

type AgentChatComposerEditorProps = {
  field?: Pick<
    React.HTMLAttributes<HTMLDivElement>,
    "id" | "aria-label" | "aria-invalid" | "aria-describedby"
  >;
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
  /** A form field uses Enter for a line break and leaves submission to the form. */
  onSend: ((mode: AgentMessageSubmitMode) => void) | null;
  catalog: AgentChatComposerEditorCatalog;
  promptRecall?: AgentChatComposerPromptRecall | undefined;
  /** The predicted next prompt that shows in place of the placeholder. Only session composers have it. */
  prediction?: ComposerPredictionModel | null | undefined;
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
 * preview of a terminal excerpt. `SessionChipCardHost` shows the card of a session chip.
 */
const useComposerChipHover = (draft: AgentChatComposerDraft) => {
  const chipTooltip = useComposerChipTooltip();
  const terminalExcerptHover = useComposerTerminalExcerptHover(draft);
  return {
    chipTooltip,
    terminalExcerptHover,
    onMouseOver: (event: ReactMouseEvent<HTMLDivElement>): void => {
      terminalExcerptHover.handleChipMouseOver(event.target);
      chipTooltip.show(event.target);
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

export function AgentChatComposerEditor(props: AgentChatComposerEditorProps): ReactElement {
  const scope = props.catalog.sessionMentionScope;
  return scope ? (
    <ComposerEditorWithSessionMentions {...props} scope={scope} />
  ) : (
    <ComposerEditorBody {...props} sessionSource={NO_SESSION_MENTIONS} />
  );
}

/** The editor of a composer that knows its workspace and its session. */
function ComposerEditorWithSessionMentions({
  scope,
  ...props
}: AgentChatComposerEditorProps & { scope: SessionMentionScope }): ReactElement {
  const sessionSource = useComposerSessionMentions({ scope, draft: props.draft });
  return <ComposerEditorBody {...props} sessionSource={sessionSource} />;
}

function useComposerEditorDom(
  editorRef: AgentChatComposerEditorProps["editorRef"],
  draftSegments: AgentChatComposerSegments,
  { chipDisplays, iconOf }: ComposerSessionChips,
  onEditorInput: () => void,
) {
  // Sync the editor DOM before pending focus runs so caret placement hits the new segments immediately.
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) {
      return;
    }
    const sessionChips = { chipDisplays, iconOf };
    if (!syncComposerDomInPlace(editor, draftSegments, sessionChips)) {
      editor.innerHTML = buildComposerContentMarkup(draftSegments, sessionChips);
    }
    onEditorInput();
  }, [draftSegments, editorRef, onEditorInput, chipDisplays, iconOf]);

  // Opening a child panel can rewrap the draft without an input event.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    let width: number | undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry || entry.contentRect.width === width) return;
      width = entry.contentRect.width;
      onEditorInput();
    });
    observer.observe(editor);
    return () => observer.disconnect();
  }, [editorRef, onEditorInput]);
}

type ComposerEditorHandlers = ReturnType<typeof useAgentChatComposerEditor>;

/**
 * The click and key handlers of the editor host. A chip action, such as opening a session or
 * removing an excerpt or a model chip, runs before the editor handlers.
 */
function useComposerChipEvents({
  disabled,
  openSegment,
  chipHover,
  removeChip,
  handleEditorClick,
  handleEditorKeyDown,
}: {
  disabled: boolean;
  openSegment: ComposerSessionMentionSource["openSegment"];
  chipHover: ReturnType<typeof useComposerChipHover>;
  removeChip: ComposerEditorHandlers["removeChip"];
  handleEditorClick: ComposerEditorHandlers["handleEditorClick"];
  handleEditorKeyDown: ComposerEditorHandlers["handleEditorKeyDown"];
}) {
  const removeFromEditor = (editor: HTMLDivElement, segmentId: string) => {
    chipHover.hide();
    editor.focus({ preventScroll: true });
    removeChip(segmentId);
  };
  const onClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const openSegmentId = readSessionMentionOpenId(event.target);
    if (openSegmentId) {
      event.preventDefault();
      event.stopPropagation();
      openSegment(openSegmentId);
      return;
    }
    const removeId = readTerminalExcerptRemoveId(event.target);
    if (!disabled && removeId) {
      event.preventDefault();
      event.stopPropagation();
      removeFromEditor(event.currentTarget, removeId);
      return;
    }
    handleEditorClick(event);
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const deleting = event.key === "Backspace" || event.key === "Delete";
    const mentionId = event.target instanceof HTMLElement && event.target.dataset.modelMention;
    if (mentionId) {
      if (!disabled && deleting && !event.nativeEvent.isComposing) {
        event.preventDefault();
        removeFromEditor(event.currentTarget, mentionId);
      } else if (event.key === "Escape") {
        event.currentTarget.focus({ preventScroll: true });
      }
      return;
    }
    if (deleting || event.key === "Escape") chipHover.hide();
    handleEditorKeyDown(event);
  };
  return { onClick, onKeyDown };
}

function ComposerEditorBody({
  sessionSource,
  field,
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
  prediction = null,
}: AgentChatComposerEditorProps & {
  sessionSource: ComposerSessionMentionSource;
}): ReactElement {
  const {
    supportsSlashCommands,
    supportsFileSearch,
    supportsSkillReferences,
    supportsSubagentReferences,
    slashCommands,
    slashCommandsError,
    isSlashCommandsLoading,
    isMcpPromptsLoading,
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
  const predictionTextId = useId();
  const chipHover = useComposerChipHover(draft);
  const draftSegments = draft.segments;

  useComposerEditorDom(editorRef, draftSegments, sessionSource, onEditorInput);

  const {
    filteredSlashCommands,
    activeSlashIndex,
    filteredSkills,
    activeSkillIndex,
    referenceMenuItems,
    showSlashMenu,
    showSkillMenu,
    slashMenuKey,
    skillMenuKey,
    activeReferenceIndex,
    showReferenceMenu,
    filesOnly,
    fileSearchError,
    isFileSearchPending,
    isFileSearchLoading,
    pullRequestPicker,
    activePullRequestIndex,
    closePullRequestMenu,
    dismissPullRequestMenu,
    focusLastTextSegment,
    focusTextSegmentAt,
    removeChip,
    selectPullRequest,
    selectSlashCommand,
    selectSkillReference,
    selectReference,
    sessionSearchError,
    modelResults,
    handleEditorInput,
    handleEditorBeforeInput,
    handleEditorPaste,
    handleEditorFocus,
    handleEditorClick,
    handleEditorKeyUp,
    handleEditorKeyDown,
    acceptPrediction,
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
    sessionMentionScope: catalog.sessionMentionScope,
    resolvePastedText: sessionSource.resolvePastedText,
    promptRecall,
    prediction,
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
      modelResults,
      sessionSearchError,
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

  const chipEvents = useComposerChipEvents({
    disabled,
    openSegment: sessionSource.openSegment,
    chipHover,
    removeChip,
    handleEditorClick,
    handleEditorKeyDown,
  });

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
          filesOnly={filesOnly}
          subagentsError={subagentsError}
          isSubagentsLoading={isSubagentsLoading}
          onRetrySubagents={retryWhenErrored(subagentsError, retrySubagents)}
          onSelectReference={selectReference}
          modelResults={modelResults}
          sessionSearchError={sessionSearchError}
        />
      ) : null}
      {showSlashMenu ? (
        <AgentChatComposerSlashMenu
          listboxId={slashListboxId}
          commands={filteredSlashCommands}
          activeIndex={activeSlashIndex}
          menuKey={slashMenuKey}
          slashCommandsError={slashCommandsError}
          isSlashCommandsLoading={isSlashCommandsLoading}
          isMcpPromptsLoading={isMcpPromptsLoading}
          onRetry={retryWhenErrored(slashCommandsError, retrySlashCommands)}
          onSelectCommand={selectSlashCommand}
        />
      ) : null}
      {visiblePullRequestPicker && pullRequestSource ? (
        <AgentChatComposerPullRequestMenu
          listboxId={pullRequestListboxId}
          picker={visiblePullRequestPicker}
          activeIndex={activePullRequestIndex}
          workspaceId={pullRequestSource.workspace.workspaceId}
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
          menuKey={skillMenuKey}
          skillsError={skillsError}
          isSkillsLoading={isSkillsLoading}
          isMcpPromptsLoading={isMcpPromptsLoading}
          onRetry={retryWhenErrored(skillsError, retrySkills)}
          onSelectSkill={selectSkillReference}
        />
      ) : null}
      <ComposerEditorCell disabled={disabled} onPressBelowEditor={focusLastTextSegment}>
        <ComposerPlaceholder
          prediction={prediction}
          predictionTextId={predictionTextId}
          placeholder={draftHasMeaningfulContent(draft) ? null : placeholder}
          onAcceptPrediction={() => {
            editorRef.current?.focus();
            acceptPrediction();
          }}
        />
        {/* The editing host holds only draft content, so text typed after a select-all stays in the draft. */}
        <div
          ref={editorRef}
          data-composer-editor
          title={title}
          data-composer-content-root
          role="combobox"
          aria-label="Message composer"
          {...field}
          aria-expanded={activePopup !== null}
          aria-controls={activePopup?.listboxId}
          aria-autocomplete="list"
          aria-activedescendant={activePopup?.activeOptionId}
          aria-describedby={prediction ? predictionTextId : field?.["aria-describedby"]}
          tabIndex={disabled ? -1 : 0}
          contentEditable={!disabled}
          suppressContentEditableWarning
          spellCheck={false}
          className={cn(
            "relative z-10 col-start-1 row-start-1 self-start min-h-11 max-h-[220px] overflow-y-auto whitespace-pre-wrap break-words px-3 py-2.5 text-[15px] leading-6 outline-none",
            !draftHasMeaningfulContent(draft) &&
              "selection:bg-transparent [&_*::selection]:bg-transparent",
            disabled ? "cursor-not-allowed opacity-60" : "cursor-text",
          )}
          aria-disabled={disabled}
          onBeforeInput={handleEditorBeforeInput}
          onPaste={handleEditorPaste}
          onInput={(event) => handleEditorInput(event.currentTarget)}
          onFocus={(event) => {
            chipHover.chipTooltip.show(event.target);
            handleEditorFocus(event);
          }}
          onClick={chipEvents.onClick}
          onKeyUp={handleEditorKeyUp}
          onKeyDown={chipEvents.onKeyDown}
          onMouseOver={chipHover.onMouseOver}
          onMouseOut={chipHover.onMouseOut}
          onBlur={(event) => {
            chipHover.hide();
            pullRequestFocus.onEditorBlur(event);
          }}
          onMouseDownCapture={(event) => {
            handleComposerMouseDownCapture(
              event,
              disabled,
              focusTextSegmentAt,
              focusLastTextSegment,
            );
          }}
        />
      </ComposerEditorCell>
      <ModelUnavailableNotice segments={draftSegments} chipDisplays={sessionSource.chipDisplays} />
    </div>
  );
}

/** Tells how to fix a draft that names a model that is no longer available. */
function ModelUnavailableNotice({
  segments,
  chipDisplays,
}: {
  segments: AgentChatComposerSegments;
  chipDisplays: ComposerSessionChips["chipDisplays"];
}): ReactElement | null {
  const unavailable = segments.some(
    (segment) => segment.kind === "model_mention" && chipDisplays[segment.id]?.unavailable,
  );
  if (!unavailable) return null;
  return (
    <p role="status" className="px-3 pb-2 text-xs text-warning-muted">
      {MODEL_UNAVAILABLE_GUIDANCE}
    </p>
  );
}
