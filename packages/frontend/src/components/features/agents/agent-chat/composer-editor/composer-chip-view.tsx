import { cn } from "@/lib/utils";
import { memo, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { useStore } from "zustand";
import { AgentChatFileReferenceChip } from "../agent-chat-file-reference-chip";
import { MessageModelMention } from "../agent-chat-model-mention";
import { PullRequestChip } from "../agent-chat-pull-request-reference-chip";
import { AgentChatSessionChip } from "../agent-chat-session-chip";
import { AgentChatSkillReferenceChip } from "../agent-chat-skill-reference-chip";
import { AgentChatSlashCommandChip } from "../agent-chat-slash-command-chip";
import { AgentChatSubagentReferenceChip } from "../agent-chat-subagent-reference-chip";
import { AgentChatTerminalExcerptChip } from "../agent-chat-terminal-excerpt-chip";
import { isInButton, type ShownChips } from "./composer-chip-node";
import type { ComposerChipSegment } from "./composer-document";

// A chip is as high as a line, so it goes 3 pixels below the letters and keeps the line height. It
// aligns to the text, because browsers do not agree on `top` and `bottom` in the aligned text span.
const CHIP_ALIGNMENT = "-mb-[3px] align-text-bottom";
const CHIP_LAYOUT_CLASS_NAME = cn("mx-0.5 mr-2 max-w-48", CHIP_ALIGNMENT);

/** A chip keeps its props for its whole life, so a typed letter does not render it again. */
const ComposerChip = memo(function ComposerChip({
  segment,
  onRemove,
}: {
  segment: ComposerChipSegment;
  onRemove: () => void;
}): ReactElement {
  switch (segment.kind) {
    case "slash_command":
      return (
        <AgentChatSlashCommandChip
          command={segment.command}
          className={cn(CHIP_LAYOUT_CLASS_NAME, "max-w-full")}
        />
      );
    case "file_reference":
      return (
        <AgentChatFileReferenceChip
          file={segment.file}
          className={cn("ml-0 mr-2 max-w-full", CHIP_ALIGNMENT)}
        />
      );
    case "skill_mention":
      return (
        <AgentChatSkillReferenceChip skill={segment.skill} className={CHIP_LAYOUT_CLASS_NAME} />
      );
    case "subagent_reference":
      return (
        <AgentChatSubagentReferenceChip
          subagent={segment.subagent}
          className={CHIP_LAYOUT_CLASS_NAME}
        />
      );
    case "terminal_excerpt":
      return (
        <AgentChatTerminalExcerptChip
          excerpt={segment.excerpt}
          className={cn("mx-0.5 mr-2", CHIP_ALIGNMENT)}
          onRemove={onRemove}
        />
      );
    case "model_mention":
      return (
        <MessageModelMention
          target={segment.target}
          className={cn("cursor-[inherit] leading-6", CHIP_ALIGNMENT)}
        />
      );
    case "pull_request_reference":
      return (
        <PullRequestChip pullRequest={segment.pullRequest} className={CHIP_LAYOUT_CLASS_NAME} />
      );
    case "session_mention":
      return (
        <AgentChatSessionChip
          address={segment.session}
          title={segment.label}
          className={cn("mr-2", CHIP_ALIGNMENT)}
        />
      );
  }
});

/** Draws each chip of the document with the chip component of the transcript. */
export function ComposerChips({ chips }: { chips: ShownChips }): ReactElement {
  return (
    <>
      {useStore(chips).map(({ key, element, segment, remove, focusEditor }) =>
        // oxlint-disable-next-line architecture/require-page-occluder -- The chip sits in the text of the editor. It is not an overlay.
        createPortal(
          <span
            role="presentation"
            // The editor keeps the focus when the user presses a button of a chip.
            onMouseDown={(event) => {
              if (isInButton(event.target)) event.preventDefault();
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") focusEditor();
              else if (event.key === "Backspace" || event.key === "Delete") remove();
              else return;
              event.preventDefault();
            }}
          >
            <ComposerChip segment={segment} onRemove={remove} />
          </span>,
          element,
          key,
        ),
      )}
    </>
  );
}
