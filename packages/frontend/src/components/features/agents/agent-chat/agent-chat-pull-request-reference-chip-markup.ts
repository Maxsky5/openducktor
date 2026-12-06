import { badgeVariants } from "@/components/ui/badge-variants";
import { cn } from "@/lib/utils";

export const AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_BASE_CLASS_NAME = cn(
  badgeVariants({ variant: "secondary" }),
  "inline-flex h-6 items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-100 px-2.5 text-xs font-medium text-emerald-800 dark:border-emerald-800/(--chip-edge) dark:bg-emerald-500/(--chip-fill) dark:text-emerald-200",
);

export const AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_ICON_CLASS_NAME =
  "inline-flex shrink-0 dark:text-emerald-300";
export const AGENT_CHAT_PULL_REQUEST_REFERENCE_CHIP_LABEL_CLASS_NAME = "truncate";

export const getAgentChatPullRequestReferenceIconMarkup = (className = "size-3.5"): string => {
  const classes = ["lucide", "lucide-git-pull-request", className].filter(Boolean).join(" ");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="${classes}" aria-hidden="true"><circle cx="18" cy="18" r="3"></circle><circle cx="6" cy="6" r="3"></circle><path d="M13 6h3a2 2 0 0 1 2 2v7"></path><line x1="6" x2="6" y1="9" y2="21"></line></svg>`;
};
