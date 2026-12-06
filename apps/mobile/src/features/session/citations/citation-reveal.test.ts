import { describe, expect, test } from "bun:test";
import {
  createCitationReveal,
  type RevealPlace,
  revealScrollOffset,
  type RevealTimers,
  scrollToReveal,
} from "./citation-reveal";

const frame = { top: 100, height: 800 };

describe("revealScrollOffset", () => {
  test("leaves a passage that shows whole", () => {
    expect(
      revealScrollOffset({ offset: 50, inverted: false, frame, mark: { top: 300, height: 40 } }),
    ).toBeNull();
  });

  test("moves a passage that the top jump button covers to the upper part of the screen", () => {
    // The mark is 10 below the frame top, under the button, and it goes to 200 below it.
    const mark = { top: 110, height: 20 };
    expect(revealScrollOffset({ offset: 1000, inverted: false, frame, mark })).toBe(810);
  });

  test("scrolls a passage below the screen to the upper part of the screen", () => {
    // The mark is 1,500 below the frame top, and it goes to 200 below it.
    const mark = { top: 1600, height: 40 };
    expect(revealScrollOffset({ offset: 50, inverted: false, frame, mark })).toBe(1350);
    expect(revealScrollOffset({ offset: 5000, inverted: true, frame, mark })).toBe(3700);
  });

  test("scrolls a passage above the screen down into view", () => {
    const mark = { top: -400, height: 40 };
    expect(revealScrollOffset({ offset: 1000, inverted: false, frame, mark })).toBe(300);
  });
});

describe("createCitationReveal", () => {
  test("reveals the reported view only after the jump ends", async () => {
    const revealed: string[] = [];
    const reveal = createCitationReveal<string>();
    const jump = Promise.withResolvers<void>();
    reveal.start(jump.promise, (view) => revealed.push(view));
    reveal.report("plan body");
    expect(revealed).toEqual([]);
    jump.resolve();
    await jump.promise;
    await Promise.resolve();
    expect(revealed).toEqual(["plan body"]);
    reveal.report("recycled row");
    expect(revealed).toEqual(["plan body"]);
  });

  test("waits for a plan that loads after the jump, and drops an older citation", async () => {
    const revealed: string[] = [];
    const reveal = createCitationReveal<string>();
    const record = (view: string) => revealed.push(view);
    const first = Promise.withResolvers<void>();
    reveal.start(first.promise, (view) => revealed.push(`old ${view}`));
    reveal.start(Promise.resolve(), record);
    await Promise.resolve();
    first.resolve();
    await first.promise;
    expect(revealed).toEqual([]);
    reveal.report("loaded plan");
    expect(revealed).toEqual(["loaded plan"]);
  });

  test("passes on a report that the view could not find the passage", async () => {
    const revealed: Array<string | null> = [];
    const reveal = createCitationReveal<string | null>();
    reveal.start(Promise.resolve(), (mark) => revealed.push(mark));
    reveal.report(null);
    await Promise.resolve();
    await Promise.resolve();
    expect(revealed).toEqual([null]);
  });
});

describe("scrollToReveal", () => {
  /** Timers that run when the test says so. */
  const manualTimers = () => {
    const waiting: Array<() => void> = [];
    const timers: RevealTimers = {
      nextFrame: (run) => waiting.push(run),
      after: (_ms, run) => waiting.push(run),
    };
    const runNext = () => waiting.shift()?.();
    return { timers, runNext, waiting };
  };

  test("scrolls to the line of a passage deep in a long block, not to the block start", () => {
    // A plan is one long list block. Its start shows on screen, and step 51 is far below it.
    let offset = 0;
    const lineInContent = 2500;
    const scrolls: number[] = [];
    const { timers, runNext, waiting } = manualTimers();
    scrollToReveal(
      {
        measure: (done) =>
          done({
            offset,
            inverted: false,
            frame,
            mark: { top: frame.top + lineInContent - offset, height: 24 },
          }),
        scrollToOffset: (next) => {
          offset = next;
          scrolls.push(next);
        },
      },
      timers,
    );
    expect(scrolls).toEqual([]);
    runNext();
    // The line goes to 200 below the frame top.
    expect(scrolls).toEqual([2300]);
    runNext();
    expect(scrolls).toEqual([2300]);
    expect(waiting).toEqual([]);
  });

  test("measures again while the rows settle, at most three times", () => {
    const scrolls: number[] = [];
    const { timers, runNext } = manualTimers();
    const place: RevealPlace = {
      offset: 0,
      inverted: false,
      frame,
      mark: { top: 1600, height: 24 },
    };
    scrollToReveal(
      { measure: (done) => done(place), scrollToOffset: (next) => scrolls.push(next) },
      timers,
    );
    for (let run = 0; run < 5; run += 1) runNext();
    expect(scrolls).toEqual([1300, 1300, 1300]);
  });

  test("does nothing when the list does not show the passage now", () => {
    const scrolls: number[] = [];
    const { timers, runNext, waiting } = manualTimers();
    scrollToReveal({ measure: () => {}, scrollToOffset: (next) => scrolls.push(next) }, timers);
    runNext();
    expect(scrolls).toEqual([]);
    expect(waiting).toEqual([]);
  });
});
