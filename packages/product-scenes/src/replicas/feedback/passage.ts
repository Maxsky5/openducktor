// The steps of a comment on a passage, as citation-selection-button.tsx and
// passage-comment-layer.tsx run them. The Comment button follows the selection while the visitor
// drags over the passage. A click on it opens the comment box at the passage, and the passage keeps a
// mark. The saved comment gets a pin in the gutter, and a chip in the composer card. The app shows
// the button, the box, and the pin at once, with no motion.
import { must } from "../../motion/dom";
import { designPixel } from "../../motion/effects";
import { gsap } from "../../motion/gsap";
import { offsetIn, type Point } from "../../motion/offset";
import type { Scene } from "../../motion/scene";
import { typeText } from "../../motion/text";
import { EASE } from "../../motion/tokens";
import type { Pointer } from "../shell/cursor";

/** The places of citation-selection-button.tsx and passage-comment-layer.tsx, in design pixels. */
const GAP = 6;
const BOX = { height: 176, width: 320, edge: 8 } as const;
const PIN = { gutter: 24, clip: 2 } as const;

type Box = Point & { width: number; height: number };

export function passageComment(scene: Scene, root: HTMLElement, cursor: Pointer) {
  const passage = must(root, "[data-passage]");
  const selection = must(passage, "[data-selection]");
  const pin = must(root, "[data-passage-pin]");
  const button = must(root, "[data-comment-button]");
  const box = must(root, "[data-comment-box]");
  const field = must(box, "[data-comment-field]");
  const text = must(field, "[data-comment-text]");
  const save = must(box, "[data-comment-save]");

  const place = (): Box => ({
    ...offsetIn(passage, root),
    width: passage.offsetWidth,
    height: passage.offsetHeight,
  });

  /** Selects the part of the passage from its start to `part`, with the button above its middle. */
  const select = (at: Box, part: number): void => {
    selection.style.setProperty("--selected", `${part}`);
    button.hidden = part <= 0;
    gsap.set(button, {
      xPercent: -50,
      x: at.x + (at.width * part) / 2,
      y: at.y - GAP * designPixel(root) - button.offsetHeight,
    });
  };

  /**
   * The pointer comes in and drags over the passage from its first letter to its last one. Returns
   * the time of the release.
   */
  const drag = (at: number, travel: number, duration: number): number => {
    const start = (): Point => {
      const { x, y, height } = place();
      return { x, y: y + height / 2 };
    };
    const pressed = cursor.point(start, at, travel) + 0.12;
    const released = cursor.drag(pressed, duration, () => {
      const at = place();
      return {
        to: { x: at.x + at.width, y: at.y + at.height / 2 },
        ease: EASE.move,
        onMove: (progress) => select(at, progress),
      };
    });
    cursor.textBeam(pressed - 0.3, released + 0.35);
    return released;
  };

  /** The comment box opens under the passage, or above it when the window has no room below. */
  const open = (at: number): void =>
    scene.at(at, () => {
      const pixel = designPixel(root);
      const { x, y, height } = place();
      const below = y + height + GAP * pixel;
      const fits = below + BOX.height * pixel <= root.clientHeight;
      const right = root.clientWidth - (BOX.width + BOX.edge) * pixel;
      selection.style.setProperty("--selected", "0");
      passage.toggleAttribute("data-marked", true);
      button.hidden = true;
      box.hidden = false;
      text.toggleAttribute("data-typing", true);
      gsap.set(box, {
        x: Math.min(Math.max(BOX.edge * pixel, x), right),
        y: fits ? below : Math.max(BOX.edge * pixel, y - (GAP + BOX.height) * pixel),
      });
    });

  /** Types the comment in the box. Returns the end of the typing. */
  const type = (comment: string, at: number, charsPerSecond: number): number =>
    typeText(scene, text, comment, at, {
      charsPerSecond,
      onText: (shown) => field.toggleAttribute("data-filled", shown !== ""),
    });

  /**
   * The box closes at `at`, and the passage gets its pin in the gutter of the text. A narrow gutter
   * moves the pin inside the edge of the transcript, so the pin always shows whole.
   */
  const keep = (at: number): void =>
    scene.at(at, () => {
      const pixel = designPixel(root);
      const thread = must(root, "[data-thread]");
      const line = must(root, "[data-passage-line]");
      const reply = must(root, "[data-passage-reply]");
      const gutter = offsetIn(reply, thread).x;
      const left = Math.max(-PIN.gutter * pixel, PIN.clip * pixel - gutter);
      box.hidden = true;
      pin.hidden = false;
      gsap.set(pin, {
        x: left - (offsetIn(line, thread).x - gutter),
        y: (line.offsetHeight - pin.offsetHeight) / 2,
      });
    });

  /** The message leaves with the comment, so the mark and the pin go away. */
  const send = (at: number): void =>
    scene.at(at, () => {
      passage.removeAttribute("data-marked");
      pin.hidden = true;
    });

  return { button, save, drag, open, type, keep, send };
}
