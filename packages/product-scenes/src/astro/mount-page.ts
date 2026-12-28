// The page script of Scene.astro: it mounts the timeline of each scene that the page shows. A loop
// scene mounts on its `data-scene` root, and a chapter player on its `data-chapters` root. A page
// can put loop scenes in a tab list with a `data-scene-tabs` root, whose tabs have the names of the
// scenes in `data-chapter`. The tab list then plays its scenes one after the other.
import { mountChapters } from "../motion/chapters";
import { all } from "../motion/dom";
import { mountLoop } from "../motion/player";
import { whenNear } from "../motion/preference";
import { ASTRO_CHAPTERS, ASTRO_TIMELINES } from "./timelines";

/** The panel of a tab list that holds a scene. The tab list plays the scene. */
const TAB_PANEL = "[data-scene-tabs] [data-chapter-panel]";

export function mountPageScenes(): void {
  for (const [name, build] of Object.entries(ASTRO_TIMELINES)) {
    for (const root of all(document, `[data-scene="${name}"]`))
      if (!root.closest(TAB_PANEL)) whenNear(root, () => mountLoop(root, build));
  }
  // The tabs replace the stacked panels of the page without JavaScript, so they mount at once: the
  // page keeps its height while the visitor scrolls. A chapter player builds its first scene when it
  // comes near the screen.
  for (const [name, builders] of Object.entries(ASTRO_CHAPTERS)) {
    const chapters = new Map(Object.entries(builders));
    for (const root of all(document, `[data-chapters="${name}"]`)) mountChapters(root, chapters);
  }
  const scenes = new Map(Object.entries(ASTRO_TIMELINES));
  for (const root of all(document, "[data-scene-tabs]")) mountChapters(root, scenes);
}
