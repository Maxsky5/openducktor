import { useLayoutEffect, useRef, useState } from "react";
import { useNarrowWindow } from "@/features/session-panels/use-narrow-window";
import { useAgentChatSettings } from "../agent-chat-settings-context";
import { MINIMAP_MIN_FRAME_WIDTH_PX, MINIMAP_RAIL_INSET_PX } from "./constants";

const RAIL_SETTLE_MS = 120;

/**
 * Gives the maximum rail height when the minimap shows, or null when it does not. It shows when
 * the setting is on, the transcript has a user message, and the transcript frame is wide
 * enough. A narrow window, where one panel fills the page, is always too narrow.
 *
 * Only the rail height is state. A horizontal panel resize changes the frame width, and a state
 * update for the width would render the whole transcript on every drag step. The width only
 * selects whether the rail shows.
 *
 * The frame does not change with the minimap gutter, so the gutter cannot toggle the minimap.
 */
export function useMinimapRailHeight(
  frame: HTMLElement | null,
  messageCount: number,
): number | null {
  // Settings are null until they load, and the minimap stays hidden until then.
  const isEnabled = useAgentChatSettings()?.showConversationMinimap === true;
  const isNarrowWindow = useNarrowWindow();
  const canShow = isEnabled && messageCount >= 1 && !isNarrowWindow;
  const [railHeight, setRailHeight] = useState<number | null>(null);
  const railHeightRef = useRef<number | null>(null);

  // The first read runs before paint, so the gutter does not appear one frame late.
  useLayoutEffect(() => {
    if (!canShow || !frame) {
      return;
    }

    const readRailHeight = () => {
      const { width, height } = frame.getBoundingClientRect();
      // A hidden kept SessionView (`display: none`) reports a zero rect; keep the last height so
      // hiding and returning does not unmount the minimap or re-measure every viewport row.
      if (width === 0 && height === 0) return;
      const next =
        width < MINIMAP_MIN_FRAME_WIDTH_PX ? null : Math.max(0, height - MINIMAP_RAIL_INSET_PX * 2);
      if (railHeightRef.current === next) return;
      railHeightRef.current = next;
      setRailHeight(next);
    };
    readRailHeight();
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(([entry]) => {
      clearTimeout(settleTimer);
      const isNarrow = entry !== undefined && entry.contentRect.width < MINIMAP_MIN_FRAME_WIDTH_PX;
      // The composer and its queue change the height on every frame of their motion, and each new
      // height renders the transcript. The rail takes the height once the motion ends.
      if (isNarrow || railHeightRef.current === null) readRailHeight();
      else settleTimer = setTimeout(readRailHeight, RAIL_SETTLE_MS);
    });
    observer.observe(frame);
    return () => {
      clearTimeout(settleTimer);
      observer.disconnect();
    };
  }, [frame, canShow]);

  return canShow ? railHeight : null;
}
