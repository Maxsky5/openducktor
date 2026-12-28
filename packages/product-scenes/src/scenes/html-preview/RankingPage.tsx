// The page that the agent publishes: a playground for the search ranking of the notes. The score
// formula is the control of the page: each weight has its slider, and the notes below rank again
// with each change. A bar shows how much each match adds to the score of its note. The page uses the
// theme of the app and no background of its own, as a page without a background gets the transcript
// surface. The custom properties hold every number, so a scene moves the page with them.
import type { CSSProperties, ReactElement } from "react";
import { Search } from "lucide-react";
import { flag } from "../../replicas/flag";
import {
  MAX_SCORE,
  MAX_WEIGHT,
  NOTES,
  orderOf,
  PRESETS,
  QUERY,
  scoreLabel,
  scoreOf,
  WEIGHT_LABELS,
  WEIGHTS,
  weightLabel,
  type Weights,
} from "./ranking";
import "./RankingPage.css";

type RankingPageProps = {
  weights: Weights;
  /** The page has a tall view, such as the full-screen view, so each note shows its excerpt. */
  tall?: boolean;
};

type Vars = CSSProperties & Record<`--${string}`, number>;

/** `text` with each match of the search marked. */
function Marked({ text }: { text: string }): ReactElement {
  const parts = text.split(new RegExp(`(${QUERY})`, "i"));
  return (
    <span>
      {parts.map((part, index) =>
        // The parts keep their order, so the index is a stable key. Each second part is a match.
        index % 2 === 1 ? <mark key={index}>{part}</mark> : part,
      )}
    </span>
  );
}

function Formula({ weights }: { weights: Weights }): ReactElement {
  return (
    <div className="rk-formula">
      <span className="rk-sign">score =</span>
      {WEIGHTS.map((weight, index) => (
        <div className="rk-term" data-weight={weight} key={weight}>
          {index > 0 && <span className="rk-sign rk-plus">+</span>}
          <span className="rk-term-name">
            <i />
            {WEIGHT_LABELS[weight]}
          </span>
          <output data-value="">{weightLabel(weights[weight])}</output>
          <span className="rk-slider" data-slider="">
            <span className="rk-slider-fill" />
            <span className="rk-thumb" data-thumb="" />
          </span>
        </div>
      ))}
    </div>
  );
}

function Notes({ weights }: { weights: Weights }): ReactElement {
  const order = orderOf(weights);
  return (
    <div className="rk-list">
      {NOTES.map(({ id, name, edited, excerpt, match }) => {
        const rank = order.indexOf(id);
        const style: Vars = {
          "--rank": rank,
          "--title": match.title,
          "--body": match.body,
          "--recent": match.recent,
        };
        return (
          <div className="rk-note" style={style} data-note={id} key={id}>
            <span className="rk-place" data-place="">
              {rank + 1}
            </span>
            <span className="rk-name">
              <b>
                <Marked text={name} />
                <small>{edited}</small>
              </b>
              <span className="rk-excerpt">
                <Marked text={excerpt} />
              </span>
            </span>
            <span className="rk-bar" data-bar="">
              {WEIGHTS.filter((weight) => match[weight] > 0).map((weight) => (
                <i data-weight={weight} key={weight} />
              ))}
              <em data-score="">{scoreLabel(scoreOf(match, weights))}</em>
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function RankingPage({ weights, tall = false }: RankingPageProps): ReactElement {
  const style: Vars = {
    "--weight-title": weights.title,
    "--weight-body": weights.body,
    "--weight-recent": weights.recent,
    "--max-weight": MAX_WEIGHT,
    "--max-score": MAX_SCORE,
  };
  const pressed = PRESETS.find((preset) =>
    WEIGHTS.every((weight) => preset.weights[weight] === weights[weight]),
  );
  return (
    <div className="rk" style={style} data-ranking="" data-tall={flag(tall)}>
      <div className="rk-top">
        <span className="rk-query">
          <Search className="i14" />
          {QUERY}
        </span>
        <span className="rk-presets">
          {PRESETS.map((preset) => (
            <span data-preset={preset.id} data-pressed={flag(preset === pressed)} key={preset.id}>
              {preset.label}
            </span>
          ))}
        </span>
      </div>
      <Formula weights={weights} />
      <Notes weights={weights} />
    </div>
  );
}
