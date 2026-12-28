// The steps of a file that the visitor opens and edits: the preview tab of FileTab.tsx, the editor
// of FileView.tsx, and the menu of FileMenu.tsx. The app shows each state in one frame. The menu of
// a scene fades in for a tenth of a second, so the eye finds its place.
import { all, must } from "../../motion/dom";
import { designPixel, fadeIn } from "../../motion/effects";
import { gsap } from "../../motion/gsap";
import { offsetIn } from "../../motion/offset";
import type { Scene } from "../../motion/scene";
import { typeText } from "../../motion/text";
import type { Pointer } from "../shell/cursor";

/** Seconds of the fade of the menu. */
const MENU_FADE = 0.1;

/** The gap between the pointer and the menu: the sideOffset of DropdownMenuContent. */
const MENU_GAP = 6;

/** The steps of the file `view` and its `tab`. */
type FileViewSteps = {
  /** Build time: the file has its saved text, and its tab is the preview tab. */
  reset: () => void;
  /** The place of the caret in the edited line, for the pointer. */
  caret: () => HTMLElement;
  /** A click in the edited line puts the caret there and marks the line. */
  focus: (at: number) => void;
  /**
   * Types the edit from `at`. The first character keeps the tab and marks the unsaved changes.
   * Returns the end time.
   */
  type: (at: number, charsPerSecond: number) => number;
  /** The save clears the marks. */
  save: (at: number) => void;
  /** The focus leaves the editor, so its caret goes. The line keeps its mark. */
  blur: (at: number) => void;
};

export function fileView(scene: Scene, view: HTMLElement, tab: HTMLElement): FileViewSteps {
  const typed = must(view, "[data-code-typed]");
  const line = typed.closest<HTMLElement>("[data-code-line]");
  if (!line) throw new Error("The edit is in no line of the file.");
  const edit = typed.textContent;
  const marks = [must(view, "[data-unsaved]"), must(tab, "[data-unsaved]")];
  const setUnsaved = (unsaved: boolean): void => {
    for (const mark of marks) mark.hidden = !unsaved;
  };

  const reset = (): void => {
    typed.textContent = "";
    line.removeAttribute("data-active");
    tab.toggleAttribute("data-preview", true);
    setUnsaved(false);
  };

  const focus = (at: number): void =>
    scene.at(at, () => {
      line.toggleAttribute("data-active", true);
      typed.toggleAttribute("data-caret", true);
    });

  const type = (at: number, charsPerSecond: number): number => {
    scene.at(at + 1 / charsPerSecond, () => {
      tab.removeAttribute("data-preview");
      setUnsaved(true);
    });
    return typeText(scene, typed, edit, at, { charsPerSecond });
  };

  const save = (at: number): void => scene.at(at, () => setUnsaved(false));

  const blur = (at: number): void => scene.at(at, () => typed.removeAttribute("data-caret"));

  return { reset, caret: () => typed, focus, type, save, blur };
}

/** The steps of the menu of a file. */
type FileMenuSteps = {
  /** Build time: the menu is closed. */
  reset: () => void;
  /** Opens the menu at the tip of the pointer. */
  open: (at: number) => void;
  /** Moves the pointer to the item `id` from `at`. Returns the arrival time. */
  point: (id: string, at: number, travel: number) => number;
};

/**
 * The menu of FileMenu.tsx in `root`, the positioned root of the window, with the pointer `cursor`.
 */
export function fileMenu(scene: Scene, root: HTMLElement, cursor: Pointer): FileMenuSteps {
  const menu = must(root, "[data-file-menu]");
  const items = all(menu, "[data-menu-item]");
  const item = (id: string): HTMLElement => must(menu, `[data-menu-item="${id}"]`);

  const activate = (active: HTMLElement | null): void => {
    for (const entry of items) entry.toggleAttribute("data-hover", entry === active);
  };

  const reset = (): void => {
    menu.hidden = true;
    activate(null);
  };

  const open = (at: number): void =>
    scene.at(at, () => {
      const { x, y } = cursor.tip();
      const pixel = designPixel(root);
      menu.hidden = false;
      // The menu stays in the window, 8 pixels from its edge, as the collision padding keeps it.
      const edge = 8 * pixel;
      gsap.set(menu, {
        top: 0,
        left: 0,
        x: Math.min(x, root.clientWidth - menu.offsetWidth - edge),
        y: Math.min(y + MENU_GAP * pixel, root.clientHeight - menu.offsetHeight - edge),
      });
      scene.run(fadeIn(menu, MENU_FADE));
    });

  /** Marks the item under the tip of the pointer. Between two groups, no item is under it. */
  const mark = (): void => {
    const { x, y } = cursor.tip();
    const under = items.find((entry) => {
      const place = offsetIn(entry, root);
      return (
        x >= place.x &&
        x < place.x + entry.offsetWidth &&
        y >= place.y &&
        y < place.y + entry.offsetHeight
      );
    });
    activate(under ?? null);
  };

  const point = (id: string, at: number, travel: number): number => {
    const arrived = cursor.point(() => item(id), at, travel);
    scene.timeline.to({}, { duration: travel, onUpdate: mark }, at);
    scene.at(arrived, () => activate(item(id)));
    return arrived;
  };

  return { reset, open, point };
}
