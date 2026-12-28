// The steps of the Agent assets page: it opens a tab, adds the row of a new asset, and shows the
// connection that a runtime reports for its new MCP server.
import { all, data, must } from "../../motion/dom";
import { fadeIn } from "../../motion/effects";
import { offsetIn, type Point } from "../../motion/offset";
import type { Scene } from "../../motion/scene";
import type { RuntimeKind } from "../../sample/models";
import type { AssetKind } from "./model";

/** Seconds that the state of a connection takes to show, so the eye finds the changed cell. */
const STATE_FADE = 0.2;

type AssetsPageSteps = {
  /** Build time: the page shows the tab `kind` without the row of `name`, and `count` rows. */
  reset: (kind: AssetKind, name: string, count: number) => void;
  tab: (kind: AssetKind) => HTMLElement;
  row: (name: string) => HTMLElement;
  /** The empty place at the end of the name column, where the pointer covers no text. */
  besideName: (name: string) => Point;
  newButton: (kind: AssetKind) => HTMLElement;
  select: (kind: AssetKind, at: number) => void;
  add: (kind: AssetKind, name: string, count: number, at: number) => void;
  connect: (name: string, runtime: RuntimeKind, at: number) => void;
  hover: (element: () => HTMLElement, from: number, until: number) => void;
};

/** The Agent assets page in the window `root`. */
export function assetsPage(scene: Scene, root: HTMLElement): AssetsPageSteps {
  const page = must(root, "[data-assets-page]");
  const tab = (kind: AssetKind): HTMLElement => must(page, `[data-assets-tab="${kind}"]`);
  const row = (name: string): HTMLElement => must(page, `[data-asset-row="${name}"]`);
  const connection = (name: string, runtime: RuntimeKind): HTMLElement =>
    must(row(name), `[data-asset-cell="${runtime}"] [data-connection]`);
  const setCount = (kind: AssetKind, count: number): void => {
    must(page, `[data-assets-count="${kind}"]`).textContent = String(count);
  };

  /** The search field, the New button, and the table of a tab show at once, as in the app. */
  const show = (kind: AssetKind): void => {
    for (const item of all(page, "[data-assets-tab]")) {
      item.toggleAttribute("data-checked", data(item, "assetsTab") === kind);
      item.removeAttribute("data-hover");
    }
    for (const part of all(page, "[data-assets-of]")) part.hidden = data(part, "assetsOf") !== kind;
  };

  return {
    reset: (kind, name, count) => {
      show(kind);
      setCount(kind, count);
      row(name).hidden = true;
      for (const state of all(row(name), "[data-connection]")) state.hidden = true;
    },
    tab,
    row,
    besideName: (name) => {
      const cell = must(row(name), "[data-asset-name]");
      const { x, y } = offsetIn(cell, root);
      return { x: x + cell.offsetWidth * 0.86, y: y + cell.offsetHeight / 2 };
    },
    newButton: (kind) => must(page, `[data-new-asset="${kind}"]`),
    select: (kind, at) => scene.at(at, () => show(kind)),
    // The save reads the list again before the dialog closes, so the row is in its place behind it.
    add: (kind, name, count, at) =>
      scene.at(at, () => {
        row(name).hidden = false;
        setCount(kind, count);
      }),
    connect: (name, runtime, at) =>
      scene.at(at, () => {
        const state = connection(name, runtime);
        state.hidden = false;
        scene.run(fadeIn(state, STATE_FADE));
      }),
    hover: (element, from, until) => {
      scene.at(from, () => element().toggleAttribute("data-hover", true));
      scene.at(until, () => element().removeAttribute("data-hover"));
    },
  };
}
