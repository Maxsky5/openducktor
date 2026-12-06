import {
  FileDiff,
  type LucideIcon,
  MessageSquareText,
  SquareDashedMousePointer,
} from "lucide-react";

/** What a feedback item points at: a passage of a chat or an artifact, diff lines, or a page. */
export type FeedbackKind = "passage" | "diff" | "page";

/** Each kind keeps its own icon and color, so the user tells them apart at a glance. */
export const FEEDBACK_KIND_ICONS = {
  passage: { icon: MessageSquareText, className: "text-[var(--citation-accent)]" },
  diff: { icon: FileDiff, className: "text-amber-600 dark:text-amber-400" },
  page: { icon: SquareDashedMousePointer, className: "text-sky-600 dark:text-sky-400" },
} satisfies Record<FeedbackKind, { icon: LucideIcon; className: string }>;
