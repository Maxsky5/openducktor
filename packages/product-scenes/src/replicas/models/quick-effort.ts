// The effort bars of a model row of QuickEffort.tsx. The product shows them and their preview at
// once, with no motion.
import { all, data, must } from "../../motion/dom";
import type { Scene } from "../../motion/scene";
import { effortLabel } from "../../sample/models";

/** The steps of the effort bars of one model row. */
type QuickEffortSteps = {
  /** Build time: the pointer is not on the row. */
  reset: () => void;
  /** The pointer comes on the row at `at`, and the bars show the first effort. */
  enter: (at: number) => void;
  /** The pointer comes on the bar of `level`, and the row previews that effort. */
  preview: (level: string, at: number) => void;
  bar: (level: string) => HTMLElement;
};

/** The effort bars of the row of the model `key` in the model picker `picker`. */
export function quickEffort(scene: Scene, picker: HTMLElement, key: string): QuickEffortSteps {
  const row = must(picker, `[data-model="${key}"]`);
  const group = must(row, "[data-quick-effort]");
  const label = must(group, "[data-quick-label]");
  const bars = all(group, "[data-quick-bar]");
  const bar = (level: string): HTMLElement => must(group, `[data-quick-bar="${level}"]`);

  const fill = (level: string): void => {
    const active = bars.indexOf(bar(level));
    bars.forEach((item, index) => item.toggleAttribute("data-on", index <= active));
    label.textContent = effortLabel(level);
  };

  const reset = (): void => {
    row.removeAttribute("data-hover");
    const [first] = bars;
    if (!first) throw new Error(`The row of ${key} has no effort bar.`);
    fill(data(first, "quickBar"));
  };

  const enter = (at: number): void =>
    scene.at(at, () => {
      row.toggleAttribute("data-hover", true);
    });

  const preview = (level: string, at: number): void => scene.at(at, () => fill(level));

  return { reset, enter, preview, bar };
}
