// The controller of DesignerPanel.tsx: the first message opens the session of a new chat, so the
// words of the new chat go, the switcher shows the title of the session, and New chat turns on.
import { must } from "../../motion/dom";
import type { Scene } from "../../motion/scene";
import { DESIGNER_TEXT } from "./designer-text";

export function designerPanel(scene: Scene, root: HTMLElement) {
  const panel = must(root, "[data-designer-panel]");
  const title = must(panel, "[data-designer-session]");
  const newChat = must(panel, "[data-designer-new]");
  const intro = must(panel, "[data-designer-intro]");

  /** Build time: a new chat is open. */
  const reset = (): void => {
    title.textContent = DESIGNER_TEXT.newChat;
    newChat.toggleAttribute("data-disabled", true);
    intro.hidden = false;
  };

  /** The first message goes at `at`: its startup card and the message take the place of the words. */
  const send = (at: number): void =>
    scene.at(at, () => {
      intro.hidden = true;
    });

  /** The host saved the session `name` at `at`, and the switcher names it. */
  const open = (name: string, at: number): void =>
    scene.at(at, () => {
      title.textContent = name;
      newChat.removeAttribute("data-disabled");
    });

  return { reset, send, open };
}
