import {
  type TerminalTextSegment,
  terminalColorValue,
} from "@openducktor/frontend-core/sessions/messages/terminal-text";
import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";

const segmentStyle = (segment: TerminalTextSegment): CSSProperties | undefined => {
  if (!segment.fg && !segment.bg) return undefined;
  return {
    color: segment.fg ? terminalColorValue(segment.fg) : undefined,
    backgroundColor: segment.bg ? terminalColorValue(segment.bg) : undefined,
  };
};

const isPlainSegment = (segment: TerminalTextSegment): boolean =>
  !segment.fg &&
  !segment.bg &&
  !segment.bold &&
  !segment.dim &&
  !segment.italic &&
  !segment.underline &&
  !segment.strikethrough;

/** A run of terminal text in its colors and styles. */
export const TerminalSegment = ({ segment }: { segment: TerminalTextSegment }): ReactNode =>
  isPlainSegment(segment) ? (
    segment.text
  ) : (
    <span
      style={segmentStyle(segment)}
      className={cn(
        segment.bold && "font-semibold",
        segment.dim && "opacity-60",
        segment.italic && "italic",
        segment.underline && "underline",
        segment.strikethrough && "line-through",
      )}
    >
      {segment.text}
    </span>
  );
