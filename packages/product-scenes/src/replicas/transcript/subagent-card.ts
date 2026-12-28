// The card of SubagentCard.tsx while its run starts, works, and ends. The app changes the words
// and the dot at once. The run time counts whole seconds while the run works, as
// use-subagent-duration.ts does, and it then shows the time of the run.
import { must } from "../../motion/dom";
import { pop } from "../../motion/effects";
import type { Scene } from "../../motion/scene";
import { EASE } from "../../motion/tokens";
import { SUBAGENT_DETAILS, type SubagentState } from "./SubagentCard";

/** The end of a run: its time in the scene, the run time of the card, and the start of the reply. */
type RunEnd = { at: number; seconds: number; reply: string };

/** The steps of a subagent card. */
type SubagentCardSteps = {
  /** The part that opens the session of the subagent. */
  open: HTMLElement;
  hover: (on: boolean) => void;
  /** Build time: the run starts, and it has no session yet. */
  starting: () => void;
  /**
   * The run works from `at`. It ends at `end.at`: the host sends the result to the parent, and
   * the card then shows the start of the reply. The run time counts to `end.seconds`.
   */
  run: (at: number, end: RunEnd) => void;
};

/** Seconds between the end of a run and the parent that has its result. */
const DELIVERY = 0.55;

/** The steps of the subagent card in `row`. */
export function subagentCard(scene: Scene, row: HTMLElement): SubagentCardSteps {
  const card = must(row, "[data-subagent]");
  const open = must(card, "[data-subagent-open]");
  const detail = must(card, "[data-subagent-detail]");
  const duration = must(card, "[data-subagent-duration]");
  const dot = must(card, "[data-subagent-dot]");

  const set = (state: SubagentState, words: string): void => {
    card.dataset.subagent = state;
    detail.textContent = words;
  };

  const starting = (): void => {
    set("starting", SUBAGENT_DETAILS.starting);
    duration.textContent = "0s";
  };

  const run = (at: number, end: RunEnd): void => {
    scene.at(at, () => set("running", SUBAGENT_DETAILS.running));
    const clock = { seconds: 0 };
    scene.timeline.to(
      clock,
      {
        seconds: end.seconds,
        duration: end.at - at,
        ease: EASE.steady,
        onUpdate: () => {
          duration.textContent = `${Math.floor(clock.seconds)}s`;
        },
      },
      at,
    );
    scene.at(end.at, () => {
      set("done", SUBAGENT_DETAILS.sending);
      scene.run(pop(dot, 1.35));
    });
    scene.at(end.at + DELIVERY, () => set("done", end.reply));
  };

  return {
    open,
    hover: (on) => {
      open.toggleAttribute("data-hover", on);
    },
    starting,
    run,
  };
}
