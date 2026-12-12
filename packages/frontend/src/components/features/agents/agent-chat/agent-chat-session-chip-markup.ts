import { badgeVariants } from "@/components/ui/badge-variants";
import { cn } from "@/lib/utils";

const SESSION_CHIP_LAYOUT_CLASS_NAME =
  "inline-flex h-6 max-w-72 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium";

/** A chip of a session that exists. */
export const AGENT_CHAT_SESSION_CHIP_CLASS_NAME = cn(
  badgeVariants({ variant: "secondary" }),
  SESSION_CHIP_LAYOUT_CLASS_NAME,
  "border-indigo-200 bg-indigo-100 text-indigo-800 dark:border-indigo-800/(--chip-edge) dark:bg-indigo-500/(--chip-fill) dark:text-indigo-200",
);

/** A chip of a session that no longer exists or whose workspace is not open. */
export const AGENT_CHAT_SESSION_CHIP_UNAVAILABLE_CLASS_NAME = cn(
  badgeVariants({ variant: "secondary" }),
  SESSION_CHIP_LAYOUT_CLASS_NAME,
  "border-border bg-muted text-muted-foreground",
);

export const AGENT_CHAT_SESSION_CHIP_BUTTON_CLASS_NAME =
  "inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-full focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
/** A chip on a tool line or above a bubble: no side margin, the line height, and it shrinks to its room. */
export const AGENT_CHAT_SESSION_CHIP_COMPACT_CLASS_NAME = "mx-0 h-5 min-w-0 max-w-full";
export const AGENT_CHAT_SESSION_CHIP_ICON_CLASS_NAME = "inline-flex shrink-0";
export const AGENT_CHAT_SESSION_CHIP_LABEL_CLASS_NAME = "min-w-0 truncate";
