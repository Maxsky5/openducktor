import { all, data, must } from "../../motion/dom";
import type { SceneBuilder } from "../../motion/scene";
import { pointer } from "../../replicas/shell/cursor";
import { fileMenu, fileView } from "../../replicas/studio/file-view";
import { selectTab } from "../../replicas/studio/side-panels";
import { heldKeys } from "../../replicas/ui/held-keys";
import { LAST_ITEM } from "./sample";

/** Seconds that the visitor reads the opened file before the pointer goes to its line. */
const READ_FILE = 0.9;

/** Seconds that the visitor sees the marks of the unsaved changes before the save. */
const READ_UNSAVED = 0.9;

/** Seconds that the pointer rests on an item of the menu. */
const REST_ITEM = 0.6;

/** Seconds that the last frame holds before the loop ends. */
const HOLD = 2.4;

/**
 * The visitor reads and edits a file beside the chat. A click on the file link in the reply opens
 * the file in the preview tab of the right panel. The visitor clicks after the text of the
 * placeholder and types. The first character keeps the tab and marks the unsaved changes, and the
 * save shortcut clears the marks. Then a right-click on the same link opens the menu of the file,
 * and the pointer goes from Open in to Reveal and to Copy relative path. A phone stage shows one
 * panel at a time, so the visitor goes back to the chat first. The markup holds the last frame.
 */
export const build: SceneBuilder = (scene) => {
  const root = must(scene.stage, "[data-root]");
  const strip = must(root, '[data-strip="right"]');
  const body = must(root, "[data-panel-body]");
  const tab = must(strip, '[data-ptab="file"]');
  const back = must(strip, "[data-back]");
  const [link] = all(root, "[data-file-link]");
  if (!link) throw new Error("The reply has no file link.");
  const file = fileView(scene, must(body, "[data-file-view]"), tab);
  const cursor = pointer(scene, root);
  const menu = fileMenu(scene, root, cursor);
  const keys = heldKeys(scene, root);
  const modifier = data(root, "saveModifier");
  // A phone stage shows the button, as a narrow window does.
  const onePanel = getComputedStyle(back).display !== "none";

  // Start: the Builder is done, and the right panel shows its changes. The file has no tab yet.
  root.dataset.focus = "chat";
  tab.hidden = true;
  selectTab(strip, body, "diffs");
  file.reset();
  menu.reset();

  // 1. The visitor selects the file link. The file opens in the preview tab.
  const selected = cursor.click(() => link, 0.6, 0.9);
  scene.at(selected + 0.05, () => {
    root.dataset.focus = "panel";
    tab.hidden = false;
    selectTab(strip, body, "file");
  });
  scene.mark("open", selected);

  // 2. The visitor clicks after the text of the placeholder and types. The tab keeps the file and
  //    marks the unsaved changes.
  const left = selected + READ_FILE;
  const placed = cursor.click(file.caret, left, 0.9);
  cursor.textBeam(left + 0.75, placed + 0.6);
  file.focus(placed + 0.03);
  scene.mark("edit", placed);
  cursor.hide(placed + 0.35);
  const typed = file.type(placed + 0.45, 11);

  // 3. The visitor saves with the keyboard. The marks go.
  const saved = typed + READ_UNSAVED;
  keys.hold([modifier], saved - 0.2);
  keys.hold([modifier, "S"], saved);
  file.save(saved + 0.12);
  keys.release(saved + 0.6);
  scene.mark("save", saved);

  // 4. The visitor right-clicks the link in the chat. The menu opens at the pointer.
  let toLink = saved + 0.9;
  if (onePanel) {
    const returned = cursor.click(() => back, toLink, 0.7);
    scene.at(returned + 0.05, () => {
      root.dataset.focus = "chat";
    });
    toLink = returned + 0.4;
  }
  file.blur(toLink + 0.6);
  const asked = cursor.click(() => link, toLink, onePanel ? 0.6 : 0.9);
  menu.open(asked + 0.05);
  scene.mark("menu", asked);

  // 5. The pointer goes down the menu: Open in, Reveal, and Copy relative path.
  const openIn = menu.point("open", asked + 0.35, 0.45);
  const reveal = menu.point("reveal", openIn + REST_ITEM, 0.55);
  const copy = menu.point(LAST_ITEM, reveal + REST_ITEM, 0.55);
  scene.endAt(copy + HOLD);
};
