import type { RoutineRunResult } from "@openducktor/contracts";
import { ROUTINE_RESULT_LABELS } from "@openducktor/frontend-core/routines/routine-labels";
import {
  CircleCheck,
  CircleMinus,
  CircleX,
  ClockAlert,
  LoaderCircle,
  type LucideIcon,
} from "lucide-react";
import type { ReactElement } from "react";
import { cn } from "@/lib/utils";

const ICONS = {
  starting: { Icon: LoaderCircle, className: "animate-spin text-muted-foreground" },
  started: { Icon: CircleCheck, className: "text-success-accent" },
  skipped: { Icon: CircleMinus, className: "text-muted-foreground" },
  missed: { Icon: ClockAlert, className: "text-warning-accent" },
  failed: { Icon: CircleX, className: "text-destructive-accent" },
} satisfies Record<RoutineRunResult, { Icon: LucideIcon; className: string }>;

/** The result of a run. Each result has its own shape, so color is never the only signal. */
export function RoutineRunIcon({ result }: { result: RoutineRunResult }): ReactElement {
  const { Icon, className } = ICONS[result];
  return (
    <Icon
      role="img"
      aria-label={ROUTINE_RESULT_LABELS[result]}
      className={cn("size-4 shrink-0", className)}
    />
  );
}
