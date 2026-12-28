/**
 * Tracks the vertical scrollbar gutter reserved by a bleeding `DialogBody` in
 * `--dialog-scrollbar-gutter` so right insets stay aligned with the header and footer whether the
 * browser reserves 0 px or a classic scrollbar width.
 */
export function observeDialogBodyGutter(element: HTMLDivElement): () => void {
  let previousGutter = 0;
  let frame: number | null = null;
  const sync = () => {
    const style = getComputedStyle(element);
    const borderX =
      (Number.parseFloat(style.borderLeftWidth) || 0) +
      (Number.parseFloat(style.borderRightWidth) || 0);
    const gutter = Math.max(0, Math.round(element.offsetWidth - element.clientWidth - borderX));
    if (gutter === previousGutter) return;
    previousGutter = gutter;
    if (gutter === 0) {
      element.style.removeProperty("--dialog-scrollbar-gutter");
    } else {
      element.style.setProperty("--dialog-scrollbar-gutter", `${gutter}px`);
    }
  };
  const scheduleSync = () => {
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      sync();
    });
  };
  sync();
  const observer = new ResizeObserver(scheduleSync);
  observer.observe(element);
  return () => {
    if (frame !== null) cancelAnimationFrame(frame);
    observer.disconnect();
    element.style.removeProperty("--dialog-scrollbar-gutter");
  };
}
