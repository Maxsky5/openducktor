import { badgeVariants } from "@/components/ui/badge-variants";
import { cn } from "@/lib/utils";

export const AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_BASE_CLASS_NAME = cn(
  badgeVariants({ variant: "secondary" }),
  "inline-flex h-6 items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-100 px-2.5 text-xs font-medium text-emerald-800 dark:border-emerald-800/(--chip-edge) dark:bg-emerald-500/(--chip-fill) dark:text-emerald-200",
);

export const AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_ICON_CLASS_NAME =
  "inline-flex shrink-0 dark:text-emerald-300";
export const AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_LABEL_CLASS_NAME = "truncate";
