import { spyOn } from "bun:test";

export function mockDialogExitDuration(duration: string) {
  const { style } = document.documentElement;
  const previous = style.getPropertyValue("--modal-close-dur");
  style.setProperty("--modal-close-dur", duration);
  return () => style.setProperty("--modal-close-dur", previous);
}

/** Simulate the exit animation from dialog.css, which happy-dom does not load. */
export const mockDialogExitMotion = (duration = "50ms") => {
  const restoreDuration = mockDialogExitDuration(duration);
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
    restoreDuration();
  };
};
