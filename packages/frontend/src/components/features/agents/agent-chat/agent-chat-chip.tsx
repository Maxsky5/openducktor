import type { ReactElement, ReactNode } from "react";
import { badgeVariants } from "@/components/ui/badge-variants";
import { cn } from "@/lib/utils";

/** The color of a chip, by what it refers to. */
const CHIP_TONES = {
  file: {
    chip: "border-sky-200 bg-sky-100 text-sky-800 dark:border-sky-800/(--chip-edge) dark:bg-sky-500/(--chip-fill) dark:text-sky-200",
    icon: "",
  },
  skill: {
    chip: "border-purple-200 bg-purple-100 text-purple-800 dark:border-purple-800/(--chip-edge) dark:bg-purple-500/(--chip-fill) dark:text-purple-200",
    icon: "dark:text-purple-300",
  },
  subagent: {
    chip: "border-teal-200 bg-teal-100 text-teal-800 dark:border-teal-800/(--chip-edge) dark:bg-teal-500/(--chip-fill) dark:text-teal-200",
    icon: "dark:text-teal-300",
  },
  pull_request: {
    chip: "border-emerald-200 bg-emerald-100 text-emerald-800 dark:border-emerald-800/(--chip-edge) dark:bg-emerald-500/(--chip-fill) dark:text-emerald-200",
    icon: "dark:text-emerald-300",
  },
  terminal: {
    chip: "border-emerald-200 bg-emerald-100 text-emerald-800 dark:border-emerald-800/(--chip-edge) dark:bg-emerald-500/(--chip-fill) dark:text-emerald-200",
    icon: "dark:text-emerald-300",
  },
  session: {
    chip: "border-indigo-200 bg-indigo-100 text-indigo-800 dark:border-indigo-800/(--chip-edge) dark:bg-indigo-500/(--chip-fill) dark:text-indigo-200",
    icon: "",
  },
  /** A session that no longer exists or whose workspace is not open. */
  unavailable: { chip: "border-border bg-muted text-muted-foreground", icon: "" },
  command: {
    chip: "border-transparent bg-yellow-300 dark:bg-yellow-500/(--chip-fill) dark:text-yellow-200",
    icon: "",
  },
} as const;

type ChatChipTone = keyof typeof CHIP_TONES;

/** The shape and the color of a chip, in the composer, the transcript, and the message queue. */
export const chatChipClassName = (tone: ChatChipTone, className?: string): string =>
  cn(
    badgeVariants({ variant: "secondary" }),
    "inline-flex h-6 max-w-full items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium",
    CHIP_TONES[tone].chip,
    className,
  );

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
      <span className={cn("inline-flex shrink-0", CHIP_TONES[tone].icon)}>{icon}</span>
      <span className="min-w-0 truncate">{label}</span>
    </>
  );
}
