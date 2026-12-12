import type {
  SessionToolStatus,
  SessionToolStatusCode,
  SessionToolStatusTone,
} from "@openducktor/frontend-core/sessions/messages/session-tool-call";
import {
  CheckCheck,
  CircleMinus,
  CircleQuestionMark,
  CircleStop,
  CircleX,
  Clock,
  Hourglass,
  type LucideIcon,
  MessageCircleQuestionMark,
  CirclePause,
  Zap,
} from "lucide-react";
import type { ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const STATUS_ICONS = {
  started: CheckCheck,
  steered: Zap,
  queued: Clock,
  uncertain: CircleQuestionMark,
  failed: CircleX,
  stopped: CircleStop,
  waiting_for_input: MessageCircleQuestionMark,
  queue_paused: CirclePause,
  removed: CircleMinus,
  still_working: Hourglass,
} as const satisfies Record<SessionToolStatusCode, LucideIcon>;

const STATUS_COLORS = {
  success: "text-success-muted",
  info: "text-info-muted",
  muted: "text-muted-foreground",
  pending: "text-pending-muted",
  warning: "text-warning-muted",
  cancelled: "text-cancelled-muted",
  destructive: "text-destructive-muted",
} as const satisfies Record<SessionToolStatusTone, string>;

/**
 * What happened to a sent message, or why a wait ended without a reply, as one colored icon. A
 * hover shows its label and what it means. Screen readers hear both.
 */
export function SessionToolStatusIcon({ status }: { status: SessionToolStatus }): ReactElement {
  const Icon = STATUS_ICONS[status.code];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* The icon stays above the press area of the line, so a hover reaches it. */}
        <span
          role="img"
          aria-label={`${status.label}. ${status.description}`}
          data-testid="session-tool-status"
          data-status={status.code}
          className={cn("pointer-events-auto inline-flex shrink-0", STATUS_COLORS[status.tone])}
        >
          <Icon aria-hidden="true" className="size-3.5" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-64">
        <p className="font-medium">{status.label}</p>
        <p className="opacity-80">{status.description}</p>
      </TooltipContent>
    </Tooltip>
  );
}
