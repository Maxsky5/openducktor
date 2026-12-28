// The steps of the terminal of TerminalOutput.tsx: the output, the selection that follows the
// pointer, and Add to chat. xterm shows each state in one frame. Add to chat of a scene fades in for
// a tenth of a second, so the eye finds it.
import { all, must } from "../../motion/dom";
import { fadeIn } from "../../motion/effects";
import { gsap } from "../../motion/gsap";
import { offsetIn, type Point } from "../../motion/offset";
import type { Scene } from "../../motion/scene";
import type { Pointer } from "../shell/cursor";

/** Seconds of the fade of Add to chat. */
const OFFER_FADE = 0.1;

/** The steps of one terminal. */
type TerminalOutputSteps = {
  /** Build time: the terminal shows its output up to the line `shown`, and it has the focus. */
  reset: (shown: number) => void;
  /** Shows the lines from `first` to `last` at `at`. */
  print: (first: number, last: number, at: number) => void;
  /** Shows the prompt at `at`, when the command ends. */
  prompt: (at: number) => void;
  /**
   * The visitor presses before the line `first`, drags to the end of the line `last`, and
   * releases. Add to chat shows at the release. Returns the time of the release.
   */
  select: (first: number, last: number, at: number, travel: number, drag: number) => number;
  /** Add to chat adds the selection to the draft, so the selection and the button go. */
  add: (at: number) => void;
  button: () => HTMLElement;
};

/** The terminal `term` in the window `root`, whose selection follows `cursor`. */
export function terminalOutput(
  scene: Scene,
  root: HTMLElement,
  term: HTMLElement,
  cursor: Pointer,
): TerminalOutputSteps {
  const lines = all(term, "[data-output-line]");
  const promptLine = must(term, "[data-output-prompt]");
  const caret = must(term, "[data-output-caret]");
  const rows = must(term, "[data-output-rows]");
  const selection = must(rows, "[data-output-selection]");
  const button = must(term, "[data-add-to-chat]");
  const line = (number: number): HTMLElement => must(term, `[data-output-line="${number}"]`);

  const reset = (shown: number): void => {
    lines.forEach((item, index) => {
      item.hidden = index >= shown;
    });
    promptLine.hidden = true;
    selection.hidden = true;
    button.hidden = true;
    caret.removeAttribute("data-blurred");
  };

  const print = (first: number, last: number, at: number): void =>
    scene.at(at, () => {
      for (const item of lines.slice(first - 1, last)) item.hidden = false;
    });

  const prompt = (at: number): void =>
    scene.at(at, () => {
      promptLine.hidden = false;
    });

  /** The place of the first cell of the line, at the middle of its row. */
  const start = (number: number): Point => {
    const place = offsetIn(line(number), root);
    return { x: place.x + 1, y: place.y + line(number).offsetHeight / 2 };
  };

  /** The place after the last cell of the line, at the middle of its last row. */
  const end = (number: number): Point => {
    const last = line(number).lastElementChild;
    if (!(last instanceof HTMLElement)) throw new Error(`The line ${number} has no text.`);
    const place = offsetIn(last, root);
    return { x: place.x + last.offsetWidth, y: place.y + last.offsetHeight / 2 };
  };

  /**
   * Selects from the line `first` to the point, and not after the line `last`. A long line takes more
   * than one row on a narrow screen, and the selection ends in the row of the point.
   */
  const selectTo = (first: number, last: number, point: Point): void => {
    const height = promptLine.offsetHeight;
    const origin = offsetIn(rows, root);
    const top = line(first).offsetTop;
    const end = line(last).offsetTop + line(last).offsetHeight;
    const bottom = gsap.utils.clamp(top + height, end, point.y - origin.y + height / 2);
    const count = Math.round((bottom - top) / height);
    gsap.set(selection, {
      top,
      height: count * height,
      "--row": `${height}px`,
      "--to": `${gsap.utils.clamp(0, rows.offsetWidth, point.x - origin.x)}px`,
    });
    selection.hidden = false;
  };

  const select = (
    first: number,
    last: number,
    at: number,
    travel: number,
    drag: number,
  ): number => {
    const pressed = cursor.point(() => start(first), at, travel) + 0.12;
    const released = cursor.drag(pressed, drag, () => ({
      to: end(last),
      onMove: () => selectTo(first, last, cursor.tip()),
    }));
    cursor.textBeam(at + travel * 0.7, released + 0.25);
    scene.at(released, () => {
      selectTo(first, last, end(last));
      button.hidden = false;
      scene.run(fadeIn(button, OFFER_FADE));
    });
    return released;
  };

  const add = (at: number): void =>
    scene.at(at, () => {
      selection.hidden = true;
      button.hidden = true;
      caret.toggleAttribute("data-blurred", true);
    });

  return { reset, print, prompt, select, add, button: () => button };
}
