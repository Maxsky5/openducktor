import type { CSSProperties, ReactElement } from "react";
import { effortLabel } from "../../sample/models";
import { flag } from "../flag";
import "./EffortTrack.css";

type TrackStyle = CSSProperties & { "--at": number; "--span": number; "--stretch": number };
type TickStyle = CSSProperties & { "--f": number };

export function EffortTrack({
  stops,
  value,
}: {
  stops: readonly string[];
  value: string;
}): ReactElement {
  const index = stops.indexOf(value);
  if (index < 0) throw new Error(`The effort track has no level ${value}.`);
  const span = stops.length - 1;
  const style: TrackStyle = { "--at": index / span, "--span": span, "--stretch": 0 };
  return (
    <div className="et" style={style} data-effort-track="">
      <span className="et-pill" />
      <span className="et-fill" />
      {stops.map((stop, i) => {
        const tick: TickStyle = { "--f": i / span };
        return (
          <span
            className="et-tick"
            style={tick}
            data-tick={stop}
            data-filled={flag(i < index)}
            key={stop}
          />
        );
      })}
      <span className="et-thumb" data-thumb="" />
      <span className="et-labels">
        {stops.map((stop, i) => (
          <span key={stop} data-effort-label={stop} data-on={flag(i === index)}>
            {effortLabel(stop)}
          </span>
        ))}
      </span>
    </div>
  );
}
