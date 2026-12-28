// The effort bars of a model row, from model-picker-quick-effort.tsx: the name of the effort under
// the pointer and one bar for each effort of the model. They show while the pointer is on the row,
// which has `data-hover`. A click on a bar selects the model with that effort and closes the picker.
// quick-effort.ts moves the preview.
import type { CSSProperties, ReactElement } from "react";
import { effortLabel, modelEfforts, type ModelRef } from "../../sample/models";
import { flag } from "../flag";
import "./QuickEffort.css";

type BarStyle = CSSProperties & { "--height": string };

export function QuickEffort({ model }: { model: ModelRef }): ReactElement {
  const levels = modelEfforts(model);
  const [first] = levels;
  if (first === undefined) throw new Error(`The model ${model.model} has no effort.`);
  return (
    <span className="qe" data-quick-effort="">
      <span className="qe-label" data-quick-label="">
        {effortLabel(first)}
      </span>
      {levels.map((level, index) => {
        const style: BarStyle = { "--height": `${50 + (index * 50) / (levels.length - 1)}%` };
        return (
          <span className="qe-bar" data-quick-bar={level} data-on={flag(index === 0)} key={level}>
            <i style={style} />
          </span>
        );
      })}
    </span>
  );
}
