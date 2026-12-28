// The Close task confirmation of CloseTaskDialog.tsx: it opens over the window with the loader of
// its reads. Then its content shows at once, and the dialog takes the size of the content, as
// observeDialogResize of dialog-resize.ts resizes it. Its confirm button closes the dialog.
import { must } from "../../motion/dom";
import type { Scene } from "../../motion/scene";
import { modal } from "../studio/modal";

/** The confirm button of the dialog, and the steps that change it. */
type CloseTaskDialogSteps = {
  confirm: () => HTMLElement;
  reset: () => void;
  open: (at: number, seconds: number) => number;
  close: (at: number) => void;
};

/** The dialog in the window `root`. */
export function closeTaskDialog(scene: Scene, root: HTMLElement): CloseTaskDialogSteps {
  const overlay = must(root, "[data-close-dialog]");
  const { box, open, close, resize } = modal(scene, root, overlay);
  const confirm = must(box, "[data-confirm]");

  /** Build time: the dialog is closed, and it reads the task when it opens. */
  const reset = (): void => {
    overlay.hidden = true;
    box.toggleAttribute("data-loading", true);
  };

  /**
   * Opens the dialog at `at`. The loader shows while the dialog reads the task for `seconds`. Then
   * the content takes the place of the loader, and the dialog goes from the height of the loader to
   * the height of the content. Returns the time when the content shows.
   */
  const openAndRead = (at: number, seconds: number): number => {
    open(at);
    const read = at + seconds;
    resize(read, () => box.removeAttribute("data-loading"));
    return read;
  };

  return { confirm: (): HTMLElement => confirm, reset, open: openAndRead, close };
}
