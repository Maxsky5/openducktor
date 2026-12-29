import { badgeVariants } from "@/components/ui/badge-variants";
import { cn } from "@/lib/utils";

export const AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_BASE_CLASS_NAME = cn(
  badgeVariants({ variant: "secondary" }),
  "inline-flex h-6 items-center gap-1.5 rounded-full border border-teal-200 bg-teal-100 px-2.5 text-xs font-medium text-teal-800 dark:border-teal-800/(--chip-edge) dark:bg-teal-500/(--chip-fill) dark:text-teal-200",
);

export const AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_ICON_CLASS_NAME =
  "inline-flex shrink-0 dark:text-teal-300";
export const AGENT_CHAT_SUBAGENT_REFERENCE_CHIP_LABEL_CLASS_NAME = "truncate";
