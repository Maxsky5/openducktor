import { spyOn } from "bun:test";

/**
 * Gives a closed dialog the exit animation of dialog.css, which happy-dom does not load. Without
 * it, Radix removes the dialog at once and `useDialogPresence` reads no exit time. Returns the
 * restore.
 */
export const mockDialogExitMotion = () => {
  document.documentElement.style.setProperty("--modal-close-dur", "50ms");
  const nativeGetComputedStyle = globalThis.getComputedStyle;
  const computedStyle = spyOn(globalThis, "getComputedStyle").mockImplementation((element) => {
    const style = nativeGetComputedStyle(element);
    const slot = element.getAttribute("data-slot");
    if (slot !== "dialog-content" && slot !== "dialog-positioner") return style;
    return Object.create(style, {
      animationName: {
        get: () => `${slot}-${element.getAttribute("data-state") === "open" ? "in" : "out"}`,
      },
      getPropertyValue: { value: style.getPropertyValue.bind(style) },
    });
  });
  return () => {
    computedStyle.mockRestore();
    document.documentElement.style.removeProperty("--modal-close-dur");
  };
};
