import { memo, type ReactElement } from "react";
import { useTranscriptSkeletonExit } from "@openducktor/frontend-core/sessions/transcript/use-transcript-skeleton-exit";
import { prefersReducedMotion } from "@/components/ui/motion";
import { cn } from "@/lib/utils";
import type { AgentChatTranscriptView } from "./use-agent-chat-rendered-transcript";

/** A skeleton shows in full after the delay and the fade of `fade-in-late`. */
const TRANSCRIPT_SKELETON_SHOWN_MS = 700;
/** The fade out of a leaving skeleton, `fade-out` for 220 ms, and one frame to spare. */
const TRANSCRIPT_SKELETON_EXIT_MS = 240;

/**
 * The widths of the placeholder turns, from the oldest to the latest: a user message, tool rows,
 * and lines of an answer.
 */
const TURNS = [
  { bubble: "w-[44%]", tools: ["w-[36%]"], answer: ["w-[92%]", "w-[68%]"] },
  { bubble: "w-[58%]", tools: ["w-[46%]", "w-[30%]"], answer: ["w-[94%]", "w-[86%]", "w-[62%]"] },
  { bubble: "w-[40%]", tools: ["w-[38%]"], answer: ["w-[90%]", "w-[74%]"] },
] as const;

// On the chat background, which is the accent color in light mode, the placeholders use the
// secondary color so they show.
const BAR = "rounded-md bg-secondary";

/**
 * Placeholder turns with the layout of a transcript, for a session that loads. The turns sit at
 * the bottom, where the latest messages show, and fade out toward the top. They appear late
 * (`fade-in-late`), so a fast load shows none. They pulse together; with reduced motion, they
 * rest. Only assistive technology reads the label, such as "Loading session". A skeleton that
 * `exits` lies behind the rows that replace it and fades out (`useTranscriptSkeletonExit`); it
 * takes no input, and assistive technology skips it.
 */
export const AgentChatTranscriptSkeleton = memo(function AgentChatTranscriptSkeleton({
  label,
  exits = false,
}: {
  label: string;
  exits?: boolean;
}): ReactElement {
  return (
    <div
      {...(exits ? { "aria-hidden": true, inert: true } : { role: "status", "aria-label": label })}
      className={cn(
        "flex min-h-0 flex-col justify-end overflow-hidden",
        exits
          ? "pointer-events-none absolute inset-0 px-4 pt-4 pb-4 animate-[fade-out_220ms_var(--motion-ease-out)_forwards]"
          : "fade-in-late flex-1",
      )}
    >
      <div
        aria-hidden="true"
        className="flex min-h-0 flex-col justify-end gap-8 overflow-hidden mask-t-from-60% motion-safe:animate-pulse"
      >
        {TURNS.map((turn) => (
          <div key={turn.bubble} className="flex shrink-0 flex-col gap-3">
            {/* The user bubble shape, `rounded-xl rounded-br-sm`, on the right. */}
            <div
              className={cn("ml-auto h-10 rounded-xl rounded-br-sm bg-secondary", turn.bubble)}
            />
            {turn.tools.map((width) => (
              <div key={width} className="flex h-6 items-center gap-2 px-1">
                <div className="size-3.5 shrink-0 rounded bg-secondary" />
                <div className={cn("h-2.5", BAR, width)} />
              </div>
            ))}
            <div className="flex flex-col gap-2.5 px-1 pt-1">
              {turn.answer.map((width) => (
                <div key={width} className={cn("h-3", BAR, width)} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
});

/**
 * The skeleton that leaves behind the rows that replace it, while it fades out, or nothing
 * (`useTranscriptSkeletonExit`). It goes before the rows, so the rows paint above it.
 */
export function LeavingAgentChatTranscriptSkeleton({
  view,
}: {
  view: AgentChatTranscriptView;
}): ReactElement | null {
  const label = useTranscriptSkeletonExit({
    skeletonLabel: view.kind === "skeleton" ? view.label : null,
    rowsShow: view.kind === "content" && view.notice?.severity !== "error",
    shownMs: TRANSCRIPT_SKELETON_SHOWN_MS,
    exitMs: TRANSCRIPT_SKELETON_EXIT_MS,
    reducedMotion: prefersReducedMotion(),
  });
  return label === null ? null : <AgentChatTranscriptSkeleton label={label} exits />;
}
