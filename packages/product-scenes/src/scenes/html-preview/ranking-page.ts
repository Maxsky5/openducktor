// The page of RankingPage.tsx as it plays in the browser of the visitor: a slider or a preset
// changes the weights, the bars and the scores follow at once, and each note glides to its new
// place when its rank changes.
import { all, data, must } from "../../motion/dom";
import { gsap } from "../../motion/gsap";
import type { Scene } from "../../motion/scene";
import { EASE } from "../../motion/tokens";
import {
  between,
  MAX_WEIGHT,
  NOTES,
  type NoteId,
  orderOf,
  type PresetId,
  presetWeights,
  scoreLabel,
  scoreOf,
  type Weight,
  type Weights,
  WEIGHTS,
  weightLabel,
} from "./ranking";

/** Seconds that a note takes to its new place, and that a preset takes to move the sliders. */
const MOVE = 0.26;
const PRESET_MOVE = 0.45;
/** The steps of a change where the scene looks for a new order. */
const STEPS = 240;

export function rankingPage(scene: Scene, page: HTMLElement) {
  const notes = NOTES.map(({ id, match }) => {
    const row = must(page, `[data-note="${id}"]`);
    return { id, match, row, place: must(row, "[data-place]"), score: must(row, "[data-score]") };
  });
  const values = new Map(
    WEIGHTS.map((weight) => [weight, must(page, `[data-weight="${weight}"] [data-value]`)]),
  );
  const thumb = (weight: Weight): HTMLElement =>
    must(page, `[data-weight="${weight}"] [data-thumb]`);
  const slider = (weight: Weight): HTMLElement =>
    must(page, `[data-weight="${weight}"] [data-slider]`);
  const preset = (id: PresetId): HTMLElement => must(page, `[data-preset="${id}"]`);

  /** Shows the sliders, the bars, and the scores for `weights` now. */
  const show = (weights: Weights): void => {
    for (const weight of WEIGHTS) {
      page.style.setProperty(`--weight-${weight}`, `${weights[weight]}`);
      const value = values.get(weight);
      if (value) value.textContent = weightLabel(weights[weight]);
    }
    for (const { match, score } of notes) score.textContent = scoreLabel(scoreOf(match, weights));
  };

  /** Build time: the page starts with `weights`, and each note is in its place. */
  const reset = (weights: Weights): void => {
    show(weights);
    const order = orderOf(weights);
    for (const { id, row, place } of notes) {
      row.style.setProperty("--rank", `${order.indexOf(id)}`);
      place.textContent = `${order.indexOf(id) + 1}`;
    }
  };

  /** The preset `id` shows as pressed from `at`. Without an id, no preset matches the weights. */
  const press = (at: number, id?: PresetId): void =>
    scene.at(at, () => {
      for (const button of all(page, "[data-preset]"))
        button.toggleAttribute("data-pressed", data(button, "preset") === id);
    });

  /**
   * The notes glide to their places in `order`. A note that goes down fades while a better note
   * passes over it, so their texts never mix.
   */
  const rerank = (order: readonly NoteId[]): void => {
    for (const { id, row, place } of notes) {
      const rank = order.indexOf(id);
      const from = Number(place.textContent) - 1;
      if (rank === from) continue;
      place.textContent = `${rank + 1}`;
      scene.run(
        gsap.to(row, { "--rank": rank, duration: MOVE, ease: EASE.chat, overwrite: "auto" }),
      );
      if (rank < from) continue;
      scene.run(
        gsap.fromTo(
          row,
          { opacity: 0.15 },
          { opacity: 1, duration: MOVE, ease: EASE.exit, clearProps: "opacity" },
        ),
      );
    }
  };

  /** Schedules each new order while the weights go from `from` to `to` on `ease`. */
  const follow = (from: Weights, to: Weights, at: number, duration: number, ease: string): void => {
    const curve = gsap.parseEase(ease);
    let last = orderOf(from);
    for (let step = 1; step <= STEPS; step += 1) {
      const order = orderOf(between(from, to, curve(step / STEPS)));
      if (order.join() === last.join()) continue;
      last = order;
      scene.at(at + (step / STEPS) * duration, () => rerank(order));
    }
  };

  /** The preset `id` moves the sliders from `from` at `at`. Returns the time when all is at rest. */
  const choose = (id: PresetId, from: Weights, at: number): number => {
    const to = presetWeights(id);
    const progress = { value: 0 };
    press(at, id);
    scene.timeline.to(
      progress,
      {
        value: 1,
        duration: PRESET_MOVE,
        ease: EASE.chat,
        onUpdate: () => show(between(from, to, progress.value)),
      },
      at,
    );
    follow(from, to, at, PRESET_MOVE, EASE.chat);
    return at + PRESET_MOVE + MOVE;
  };

  /** The page draws its bars from their baseline at `at`, one row after the other. */
  const draw = (at: number): void =>
    scene.at(at, () => {
      const bars = [...notes]
        .sort((a, b) => Number(a.place.textContent) - Number(b.place.textContent))
        .map(({ row }) => must(row, "[data-bar]"));
      scene.run(
        gsap.fromTo(
          bars,
          { clipPath: "inset(0% 100% 0% 0%)" },
          {
            clipPath: "inset(0% 0% 0% 0%)",
            duration: 0.55,
            stagger: 0.045,
            ease: EASE.chat,
            clearProps: "clipPath",
          },
        ),
      );
    });

  /** The distance that the thumb of a slider moves, in CSS pixels, for one unit of its weight. */
  const travel = (weight: Weight): number => {
    const track = slider(weight).offsetWidth;
    return (track - thumb(weight).offsetWidth) / MAX_WEIGHT;
  };

  return { reset, show, press, follow, choose, draw, thumb, travel, preset };
}
