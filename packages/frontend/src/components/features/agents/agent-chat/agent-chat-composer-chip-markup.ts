import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentRuntimeIcon } from "../agent-runtime-icon";
import { ModelMention } from "./agent-chat-model-mention";
import type { ModelTarget, PullRequestReference, SessionKey } from "@openducktor/contracts";
import type { AgentSkillReference, AgentSubagentReference } from "@openducktor/core";
import type { SessionChipDisplay } from "@openducktor/frontend-core/sessions/session-directory-presentation";
import {
  formatTerminalExcerptName,
  formatTerminalExcerptRowRange,
  formatTerminalExcerptSource,
  type TerminalExcerpt,
} from "@openducktor/frontend-core/terminals/terminal-excerpt";
import { pullRequestChipLabel } from "@openducktor/frontend-core/tasks/pull-requests/pull-request-presentation";
import { mountFileTypeIconSprite } from "@/components/ui/file-type-icons";
import { cn } from "@/lib/utils";
import type { AgentChatFileReferenceChipFile } from "./agent-chat-file-reference-chip";
import {
  AGENT_CHAT_FILE_REFERENCE_CHIP_BASE_CLASS_NAME,
  AGENT_CHAT_FILE_REFERENCE_CHIP_ICON_CLASS_NAME,
  AGENT_CHAT_FILE_REFERENCE_CHIP_LABEL_CLASS_NAME,
} from "./agent-chat-file-reference-chip-classnames";
import { getAgentChatFileReferenceIconMarkup } from "./agent-chat-file-reference-icon-markup";
import {
  AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_BASE_CLASS_NAME,
  AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_ICON_CLASS_NAME,
  AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_LABEL_CLASS_NAME,
  getAgentChatPullRequestReferenceIconMarkup,
} from "./agent-chat-pull-request-reference-chip-markup";
import {
  AGENT_CHAT_SESSION_CHIP_BUTTON_CLASS_NAME,
  AGENT_CHAT_SESSION_CHIP_CLASS_NAME,
  AGENT_CHAT_SESSION_CHIP_ICON_CLASS_NAME,
  AGENT_CHAT_SESSION_CHIP_LABEL_CLASS_NAME,
  AGENT_CHAT_SESSION_CHIP_UNAVAILABLE_CLASS_NAME,
} from "./agent-chat-session-chip-markup";
import { type SessionIconOf, sessionIconMarkup } from "./session-icon-of";
import { sessionCardAttributes } from "./session-card-attributes";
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
import {
  AGENT_CHAT_TERMINAL_EXCERPT_CHIP_BASE_CLASS_NAME,
  AGENT_CHAT_TERMINAL_EXCERPT_CHIP_ICON_CLASS_NAME,
  AGENT_CHAT_TERMINAL_EXCERPT_CHIP_NAME_CLASS_NAME,
  AGENT_CHAT_TERMINAL_EXCERPT_CHIP_RANGE_CLASS_NAME,
  AGENT_CHAT_TERMINAL_EXCERPT_CHIP_REMOVE_CLASS_NAME,
  getAgentChatTerminalExcerptCloseIconMarkup,
  getAgentChatTerminalExcerptIconMarkup,
} from "./agent-chat-terminal-excerpt-chip-markup";

/**
 * The markup of the chips in the composer editor. The editor draws its content as markup, so each
 * chip carries the data attributes that the editor reads back.
 */

/** The extra class names of a session chip in the editor. */
const COMPOSER_SESSION_CHIP_LAYOUT_CLASS_NAME = "mx-0.5 mr-2 align-middle";

export const escapeHtml = (value: string): string => {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
};

export const buildComposerFileReferenceChipMarkup = (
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

export const buildComposerSkillReferenceChipMarkup = (
  skill: AgentSkillReference,
  segmentId: string,
): string => {
  return `<span contenteditable="false" data-chip-segment-id="${escapeHtml(segmentId)}" data-segment-id="${escapeHtml(segmentId)}" data-skill-reference-name="${escapeHtml(skill.name)}" class="${escapeHtml(
    cn(AGENT_CHAT_SKILL_REFERENCE_CHIP_BASE_CLASS_NAME, "mx-0.5 mr-2 max-w-48 align-middle"),
  )}"><span class="${escapeHtml(AGENT_CHAT_SKILL_REFERENCE_CHIP_ICON_CLASS_NAME)}">${getAgentChatSkillReferenceIconMarkup()}</span><span class="${escapeHtml(AGENT_CHAT_SKILL_REFERENCE_CHIP_LABEL_CLASS_NAME)}">${escapeHtml(skill.name)}</span></span>`;
};

export const buildComposerSubagentReferenceChipMarkup = (
  subagent: AgentSubagentReference,
  segmentId: string,
): string => {
  return `<span contenteditable="false" data-chip-segment-id="${escapeHtml(segmentId)}" data-segment-id="${escapeHtml(segmentId)}" data-subagent-reference-name="${escapeHtml(subagent.name)}" class="${escapeHtml(
    cn(AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_BASE_CLASS_NAME, "mx-0.5 mr-2 max-w-48 align-middle"),
  )}"><span class="${escapeHtml(AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_ICON_CLASS_NAME)}">${getAgentChatSubagentReferenceIconMarkup()}</span><span class="${escapeHtml(AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_LABEL_CLASS_NAME)}">${escapeHtml(subagent.name)}</span></span>`;
};

export const buildComposerTerminalExcerptChipMarkup = (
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

export const buildComposerModelChipMarkup = (
  target: ModelTarget,
  segmentId: string,
  display: SessionChipDisplay | undefined,
) =>
  renderToStaticMarkup(createElement(ModelMention, { target, segmentId, display }), {
    identifierPrefix: segmentId,
  });

export const buildComposerPullRequestReferenceChipMarkup = (
  pullRequest: PullRequestReference,
  segmentId: string,
): string => {
  return `<span contenteditable="false" data-chip-segment-id="${escapeHtml(segmentId)}" data-segment-id="${escapeHtml(segmentId)}" data-pull-request-url="${escapeHtml(pullRequest.url)}" data-chip-tooltip="${escapeHtml(pullRequest.title)}" class="${escapeHtml(
    cn(AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_BASE_CLASS_NAME, "mx-0.5 mr-2 max-w-48 align-middle"),
  )}"><span class="${escapeHtml(AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_ICON_CLASS_NAME)}">${getAgentChatPullRequestReferenceIconMarkup()}</span><span class="${escapeHtml(AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_LABEL_CLASS_NAME)}">${escapeHtml(pullRequestChipLabel(pullRequest))}</span></span>`;
};

export const buildComposerSessionMentionChipMarkup = (
  session: SessionKey,
  icon: ReturnType<SessionIconOf>,
  display: SessionChipDisplay,
  segmentId: string,
): string => {
  const iconMarkup = display.runtime
    ? renderToStaticMarkup(
        createElement(
          "span",
          { role: "img", "aria-label": display.runtime.label, title: display.runtime.label },
          createElement(AgentRuntimeIcon, {
            runtimeKind: display.runtime.kind,
            className: "size-3.5",
          }),
        ),
        { identifierPrefix: segmentId },
      )
    : sessionIconMarkup(icon.Icon);
  const { label, unavailable } = display;
  // A chip of a session that loaded opens the card of its session while the pointer rests on it.
  const cardAttributes = unavailable
    ? ""
    : Object.entries(sessionCardAttributes(session))
        .map(([name, value]) => ` ${name}="${escapeHtml(value)}"`)
        .join("");
  return `<span contenteditable="false" data-chip-segment-id="${escapeHtml(segmentId)}" data-segment-id="${escapeHtml(segmentId)}" data-session-mention-segment-id="${escapeHtml(segmentId)}" data-session-mention-shown="${escapeHtml(sessionChipShownKey(display, icon.key))}" data-testid="session-mention-chip" class="${escapeHtml(
    cn(
      unavailable
        ? AGENT_CHAT_SESSION_CHIP_UNAVAILABLE_CLASS_NAME
        : AGENT_CHAT_SESSION_CHIP_CLASS_NAME,
      COMPOSER_SESSION_CHIP_LAYOUT_CLASS_NAME,
    ),
  )}"><button type="button" data-session-mention-open-id="${escapeHtml(segmentId)}"${cardAttributes} aria-label="Open session: ${escapeHtml(label)}" class="${escapeHtml(AGENT_CHAT_SESSION_CHIP_BUTTON_CLASS_NAME)}"><span class="${escapeHtml(AGENT_CHAT_SESSION_CHIP_ICON_CLASS_NAME)}">${iconMarkup}</span><span class="${escapeHtml(AGENT_CHAT_SESSION_CHIP_LABEL_CLASS_NAME)}">${escapeHtml(label)}</span></button></span>`;
};

/** Changes when the shown title, the availability, or the icon of a chip changes, so the editor redraws it. */
export const sessionChipShownKey = (
  { label, unavailable, runtime }: SessionChipDisplay,
  iconKey: string,
): string =>
  `${unavailable ? "unavailable" : "available"}:${runtime ? JSON.stringify(runtime) : iconKey}:${label}`;

/** The segment ID of the session chip whose open button the event hit, or null. */
export const readSessionMentionOpenId = (target: EventTarget | null): string | null => {
  if (!(target instanceof Element)) return null;
  return (
    target.closest<HTMLElement>("[data-session-mention-open-id]")?.dataset.sessionMentionOpenId ??
    null
  );
};
