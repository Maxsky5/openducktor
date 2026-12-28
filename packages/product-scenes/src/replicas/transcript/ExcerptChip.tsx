// The chip of an excerpt of a terminal, from agent-chat-terminal-excerpt-chip.tsx and
// agent-chat-composer-chip-markup.ts: the name of the terminal and the rows that the visitor
// selected. The chip of the draft has a button that removes it, and the chip of a sent message has
// none.
import { SquareTerminal, X } from "lucide-react";
import type { ComponentProps, ReactElement } from "react";
import { classes } from "../classes";
import "./ExcerptChip.css";

/** The rows of the terminal that an excerpt holds. The first row of the scrollback is 1. */
export type Excerpt = { terminal: string; first: number; last: number };

/** The rows of `excerpt`, as formatTerminalExcerptRowRange writes them. */
export function excerptRows({ first, last }: Excerpt): string {
  return first === last ? `line ${first}` : `lines ${first}-${last}`;
}

type ExcerptChipProps = ComponentProps<"span"> & {
  excerpt: Excerpt;
  /** The chip is in the draft, so it has the button that removes it. */
  draft?: boolean;
};

export function ExcerptChip({
  excerpt,
  draft = false,
  className,
  ...attributes
}: ExcerptChipProps): ReactElement {
  return (
    <span className={classes("excerpt-chip", className)} {...attributes}>
      <SquareTerminal className="i14" />
      <span className="excerpt-name">{excerpt.terminal}</span>
      <span className="excerpt-rows">{excerptRows(excerpt)}</span>
      {draft && (
        <span className="excerpt-remove">
          <X className="i12" />
        </span>
      )}
    </span>
  );
}
