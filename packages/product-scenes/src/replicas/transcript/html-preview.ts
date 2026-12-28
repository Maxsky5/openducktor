// The steps of HtmlPreviewRow.tsx: the agent writes the odt_publish_html call, the call runs, and
// the page takes the place of the tool line and loads.
import type { Scene } from "../../motion/scene";
import type { HtmlPreviewState } from "./HtmlPreviewRow";
import type { transcript } from "./rows";

type Rows = Pick<ReturnType<typeof transcript>, "show">;

/** Seconds from the start of the call to each of its next states. */
type PublishTimes = {
  /** The agent wrote the page, and the call runs. */
  running: number;
  /** The host stored the page, and the page loads. */
  loading: number;
  /** The page shows. */
  ready: number;
};

/**
 * Shows the row `row` at `at` while the agent writes the page, then the page itself. Returns the
 * time when the page shows.
 */
export function publishPreview(
  scene: Scene,
  rows: Rows,
  row: HTMLElement,
  at: number,
  times: PublishTimes,
): number {
  const setState = (state: HtmlPreviewState): void => {
    row.dataset.state = state;
  };
  setState("preparing");
  rows.show(row, at);
  scene.at(at + times.running, () => setState("running"));
  scene.at(at + times.loading, () => setState("loading"));
  scene.at(at + times.ready, () => setState("ready"));
  return at + times.ready;
}
