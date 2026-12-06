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
import { type ReactElement, useEffect, useId, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { badgeVariants } from "@/components/ui/badge-variants";
import { mountFileTypeIconSprite } from "@/components/ui/file-type-icons";
import { cn } from "@/lib/utils";
import {
  type AgentChatComposerDraft,
  draftHasMeaningfulContent,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import {
  getComposerPopupOptionId,
  resolveAgentChatComposerReferenceMenuVisibility,
} from "./agent-chat-composer-menu-state";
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
import type { AgentChatComposerPromptRecall } from "./agent-chat-prompt-recall";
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
  return `<span contenteditable="false" data-chip-segment-id="${escapeHtml(segmentId)}" data-segment-id="${escapeHtml(segmentId)}" data-file-reference-path="${escapeHtml(file.path)}" class="${escapeHtml(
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

const COMPOSER_FILE_REFERENCE_TOOLTIP_OFFSET = 8;
const COMPOSER_FILE_REFERENCE_TOOLTIP_TOP_MINIMUM = 40;
const COMPOSER_TEXT_SEGMENT_BASE_CLASS_NAME =
  "whitespace-pre-wrap break-words align-middle leading-6 outline-none";
const COMPOSER_TEXT_SEGMENT_TRAILING_LINE_CLASS_NAME =
  "after:inline-block after:h-6 after:w-px after:align-bottom after:content-['']";
type ComposerFileReferenceTooltipState = {
  path: string;
  left: number;
  top: number;
  side: "top" | "bottom";
};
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

const readComposerFileReferenceChipElement = (target: EventTarget | null): HTMLElement | null => {
  if (!(target instanceof Element)) {
    return null;
  }

  const chip = target.closest("[data-file-reference-path]");
  return chip instanceof HTMLElement ? chip : null;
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
    segment?.kind === "subagent_reference"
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

const readComposerFileReferenceTooltipState = (
  target: EventTarget | null,
): ComposerFileReferenceTooltipState | null => {
  const chip = readComposerFileReferenceChipElement(target);
  const path = chip?.dataset.fileReferencePath;
  if (!chip || !path) {
    return null;
  }

  const chipBounds = chip.getBoundingClientRect();
  const side = chipBounds.top >= COMPOSER_FILE_REFERENCE_TOOLTIP_TOP_MINIMUM ? "top" : "bottom";

  return {
    path,
    left: chipBounds.left + chipBounds.width / 2,
    top:
      side === "top"
        ? chipBounds.top - COMPOSER_FILE_REFERENCE_TOOLTIP_OFFSET
        : chipBounds.bottom + COMPOSER_FILE_REFERENCE_TOOLTIP_OFFSET,
    side,
  };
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

      return (
        node.dataset.chipSegmentId === segment.id &&
        node.dataset.fileReferencePath === segment.file.path &&
        (node.textContent ?? "").includes(segment.file.name)
      );
    })
  );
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
};

type AgentChatComposerEditorProps = {
  title?: string | undefined;
  draft: AgentChatComposerDraft;
  onDraftChange: (draft: AgentChatComposerDraft) => void;
  onAddFiles: (files: File[]) => void;
  placeholder: string;
  disabled: boolean;
  editorRef: React.RefObject<HTMLDivElement | null>;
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
}): ActiveComposerPopup | null => {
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

export function AgentChatComposerEditor({
  title,
  draft,
  onDraftChange,
  onAddFiles,
  placeholder,
  disabled,
  editorRef,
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
  } = catalog;
  const referenceListboxId = useId();
  const slashListboxId = useId();
  const skillListboxId = useId();
  const [composerFileReferenceTooltip, setComposerFileReferenceTooltip] =
    useState<ComposerFileReferenceTooltipState | null>(null);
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
    focusLastTextSegment,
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
    promptRecall,
  });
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
  });

  useLayoutEffect(() => {
    if (!composerFileReferenceTooltip) {
      return;
    }

    const hideTooltip = (): void => {
      setComposerFileReferenceTooltip(null);
    };

    window.addEventListener("resize", hideTooltip);
    window.addEventListener("scroll", hideTooltip, true);
    return () => {
      window.removeEventListener("resize", hideTooltip);
      window.removeEventListener("scroll", hideTooltip, true);
    };
  }, [composerFileReferenceTooltip]);

  return (
    <div className="relative">
      {composerFileReferenceTooltip
        ? createPortal(
            <div
              data-page-occluder=""
              className={cn(
                "pointer-events-none fixed z-50 max-w-80 rounded-md bg-foreground px-3 py-1.5 text-xs text-background text-balance shadow-sm",
                composerFileReferenceTooltip.side === "top"
                  ? "-translate-x-1/2 -translate-y-full"
                  : "-translate-x-1/2",
              )}
              style={{
                left: `${composerFileReferenceTooltip.left}px`,
                top: `${composerFileReferenceTooltip.top}px`,
              }}
            >
              <div>{composerFileReferenceTooltip.path}</div>
              <div
                className={cn(
                  "absolute left-1/2 size-2.5 -translate-x-1/2 rotate-45 bg-foreground",
                  composerFileReferenceTooltip.side === "top"
                    ? "bottom-0 translate-y-1/2"
                    : "top-0 -translate-y-1/2",
                )}
              />
            </div>,
            document.body,
          )
        : null}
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
        onClick={handleEditorClick}
        onKeyUp={handleEditorKeyUp}
        onKeyDown={handleEditorKeyDown}
        onMouseOver={(event) => {
          const nextTooltip = readComposerFileReferenceTooltipState(event.target);
          if (!nextTooltip) {
            return;
          }

          setComposerFileReferenceTooltip((current) => {
            if (
              current?.path === nextTooltip.path &&
              current.left === nextTooltip.left &&
              current.top === nextTooltip.top &&
              current.side === nextTooltip.side
            ) {
              return current;
            }

            return nextTooltip;
          });
        }}
        onMouseOut={(event) => {
          const currentChip = readComposerFileReferenceChipElement(event.target);
          if (!currentChip) {
            return;
          }

          const nextChip = readComposerFileReferenceChipElement(event.relatedTarget);
          if (currentChip === nextChip) {
            return;
          }

          setComposerFileReferenceTooltip(null);
        }}
        onBlur={() => {
          setComposerFileReferenceTooltip(null);
        }}
        onMouseDownCapture={(event) => {
          if (disabled || !shouldRedirectShellClickToComposer(event.target, event.currentTarget)) {
            return;
          }
          event.preventDefault();
          focusLastTextSegment();
        }}
      />
    </div>
  );
}
