// The rows that come live in a mobile transcript, as ArrivalView of transcript-row.tsx in
// apps/mobile/src/features/session/transcript: a message, a tool run, a workflow card, or the
// "Worked for" line that comes while the agent works fades and rises into its place once. The rows
// that a session opens with do not move. The parts of the row move, so a row that covers a folding
// run stays opaque, as a cell of the list does.
import { designPixel } from "../../motion/effects";
import { gsap } from "../../motion/gsap";
import type { Scene } from "../../motion/scene";
import { transcript } from "../transcript/rows";
import { APP_EASE_OUT } from "./app-motion";

/** RISE_IN of theme/tokens.ts: the row fades in and rises 4 points in 200 ms. */
export const RISE_IN = { rise: 4, duration: 0.2 };

/** Fades `parts` in while they rise into their place. */
export function rise(parts: readonly Element[]): gsap.core.Tween {
  const [first] = parts;
  if (!first) throw new Error("The row has no parts that come in.");
  return gsap.fromTo(
    parts,
    { autoAlpha: 0, y: RISE_IN.rise * designPixel(first) },
    {
      autoAlpha: 1,
      y: 0,
      duration: RISE_IN.duration,
      ease: APP_EASE_OUT,
      clearProps: "opacity,visibility,transform",
    },
  );
}

/** Fades the row `row` in while it rises into its place. */
export const riseRow = (row: HTMLElement): gsap.core.Tween => rise([...row.children]);

/** The rows that come in the transcript of the session screen `screen`. */
export function arrivals(scene: Scene, screen: HTMLElement) {
  const rows = transcript(scene, screen);

  /** The row `row` comes at `at`. */
  const show = (row: HTMLElement, at: number): void =>
    scene.at(at, () => {
      row.hidden = false;
      scene.run(riseRow(row));
    });

  /** The message `row` comes at `at` and streams its text. Returns the end of the text. */
  const say = (row: HTMLElement, at: number): number => {
    const end = rows.say(row, at);
    scene.at(at, () => scene.run(riseRow(row)));
    return end;
  };

  return { show, say };
}
