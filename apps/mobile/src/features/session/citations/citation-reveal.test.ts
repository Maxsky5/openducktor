import { describe, expect, test } from "bun:test";
import { createCitationReveal, revealScrollOffset } from "./citation-reveal";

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
