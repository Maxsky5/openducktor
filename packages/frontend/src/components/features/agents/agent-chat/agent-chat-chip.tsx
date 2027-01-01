import type { ReactElement, ReactNode } from "react";
import { type ChatChipTone, chatChipIconClassName } from "./agent-chat-chip-tone";

/** The icon and the label of a chip. A long label ends with an ellipsis. */
export function ChatChipContent({
  tone,
  icon,
  label,
}: {
  tone: ChatChipTone;
  icon: ReactNode;
  label: string;
}): ReactElement {
  return (
    <>
      <span className={chatChipIconClassName(tone)}>{icon}</span>
      <span className="min-w-0 truncate">{label}</span>
    </>
  );
}
