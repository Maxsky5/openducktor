// The startup card of StartupCard.tsx at the top of a transcript: it comes in with the first
// message, folded to its title row with the running step, the visitor can open the card and the
// details of a step, and a clean start folds the card again when the session is ready.
import { all, must } from "../../motion/dom";
import { designPixel, riseIn } from "../../motion/effects";
import type { Scene } from "../../motion/scene";
import { EASE } from "../../motion/tokens";
import type { StepState } from "./StartupProgress";

/** inline-startup-enter of inline-session-startup.css: 180 ms, from 4 pixels higher. */
const ENTER = { duration: 0.18, rise: 4 } as const;

/** The activity of a start before its first step, as startupActivity of startup-summary.ts words it. */
export const SUBMITTING = "Submitting request";

/** The steps of the startup card in `root`. */
export function startupCard(scene: Scene, root: HTMLElement) {
  const owner = must(root, "[data-startup-card]");
  const box = must(owner, "[data-startup-box]");
  const toggle = must(box, "[data-startup-toggle]");
  const activity = must(box, "[data-startup-activity]");
  const count = must(box, "[data-step-count]");
  const step = (id: string): HTMLElement => must(box, `[data-step="${id}"]`);

  /** Build time: the card waits for the first message, folded, with each step pending. */
  const reset = (): void => {
    owner.hidden = true;
    box.dataset.phase = "running";
    box.removeAttribute("data-open");
    activity.textContent = SUBMITTING;
    for (const row of all(box, "[data-step]")) {
      row.dataset.state = "pending";
      row.removeAttribute("data-open");
    }
    for (const details of all(box, "[data-step-details]")) details.hidden = true;
    count.textContent = "0";
  };

  /** The card comes in at `at` with a short fade and fall. */
  const show = (at: number): void =>
    scene.at(at, () => {
      owner.hidden = false;
      const rise = -ENTER.rise * designPixel(root);
      scene.run(riseIn(owner, rise, ENTER.duration, 0, EASE.glide));
    });

  /** Sets the state of the step `id` at `at`, and counts the completed steps. */
  const setStep = (id: string, state: StepState, at: number): void =>
    scene.at(at, () => {
      step(id).dataset.state = state;
      if (state === "running") activity.textContent = must(step(id), ".su-label").textContent;
      count.textContent = String(all(box, '[data-step][data-state="completed"]').length);
    });

  /** The step `id` runs from `at` for `seconds`. Returns the time when it completes. */
  const runStep = (id: string, at: number, seconds: number): number => {
    setStep(id, "running", at);
    setStep(id, "completed", at + seconds);
    return at + seconds;
  };

  /**
   * The pointer is over the title row from `at` until `until`, and a click at `click` opens the
   * card.
   */
  const open = (at: number, click: number, until: number): void => {
    scene.at(at, () => toggle.toggleAttribute("data-hover", true));
    scene.at(click, () => box.toggleAttribute("data-open", true));
    scene.at(until, () => toggle.removeAttribute("data-hover"));
  };

  /** The row of the step `id`. */
  const row = (id: string): HTMLElement => must(step(id), "[data-step-row]");

  /** The chevron at the end of the row of the step `id`, for the pointer. */
  const chevron = (id: string): HTMLElement => must(step(id), "[data-step-chevron]");

  /**
   * The pointer is over the row of the step `id` from `at` until `until`, and a click at `click`
   * opens its details: the chevron turns, and the details show under the row.
   */
  const openDetails = (id: string, at: number, click: number, until: number): void => {
    scene.at(at, () => row(id).toggleAttribute("data-hover", true));
    scene.at(click, () => {
      step(id).toggleAttribute("data-open", true);
      must(step(id), "[data-step-details]").hidden = false;
    });
    scene.at(until, () => row(id).removeAttribute("data-hover"));
  };

  /** The session is ready at `at`: the check and the close button show, and the card folds. */
  const ready = (at: number): void =>
    scene.at(at, () => {
      box.dataset.phase = "ready";
      box.removeAttribute("data-open");
    });

  return { reset, show, runStep, toggle, open, chevron, openDetails, ready };
}
