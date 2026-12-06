import { type ComponentRef, type RefObject, useCallback, useState } from "react";
import type { View } from "react-native";
import type { MarkdownMarkLayout } from "@/rich-content/markdown/markdown-context";
import {
  createCitationReveal,
  type RevealTimers,
  scrollToReveal,
  type WindowBox,
} from "./citation-reveal";

/** The timers of a reveal on the device. */
export const REVEAL_TIMERS: RevealTimers = {
  nextFrame: (run) => {
    requestAnimationFrame(run);
  },
  after: (ms, run) => {
    setTimeout(run, ms);
  },
};

/** Measures the list frame and the line of a passage in the window. */
export const measureMark = (
  frame: ComponentRef<typeof View>,
  mark: MarkdownMarkLayout,
  done: (frame: WindowBox, mark: WindowBox) => void,
): void =>
  frame.measureInWindow((_frameX, frameTop, _frameWidth, frameHeight) =>
    mark.view.measureInWindow((_x, viewTop, _width, viewHeight) =>
      done(
        { top: frameTop, height: frameHeight },
        { top: viewTop + mark.top, height: mark.height ?? viewHeight },
      ),
    ),
  );

/** A document list that a reveal scrolls: its scroll offset now, and a scroll without motion. */
export type MarkRevealList = {
  offset: () => number;
  scrollToOffset: (offset: number) => void;
};

/**
 * The reveal of a cited passage in a document list, such as a task document or a Markdown
 * artifact. Give `report` to `MarkdownMarkRevealContext`, so the marked text reports the line where
 * the passage starts. `start` begins a reveal with the jump of the list to the row of the passage.
 * After the jump and the report, the list scrolls so that the line shows.
 */
export const useListMarkReveal = (frameRef: RefObject<ComponentRef<typeof View> | null>) => {
  const [reveal] = useState(createCitationReveal<MarkdownMarkLayout | null>);
  const start = useCallback(
    (jump: Promise<void>, list: MarkRevealList) =>
      reveal.start(jump, (mark) => {
        // The math page did not find the passage. The block still shows the mark.
        if (mark === null) return;
        scrollToReveal(
          {
            measure: (done) => {
              const frame = frameRef.current;
              if (frame === null) return;
              measureMark(frame, mark, (frameBox, markBox) =>
                done({ offset: list.offset(), inverted: false, frame: frameBox, mark: markBox }),
              );
            },
            scrollToOffset: list.scrollToOffset,
          },
          REVEAL_TIMERS,
        );
      }),
    [frameRef, reveal],
  );
  return { start, report: reveal.report };
};
