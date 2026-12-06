/** The isolated world of the wheel pan script, so page code cannot read it or call its binding. */
export const BROWSER_WHEEL_PAN_WORLD = "__openducktor_wheel_pan";
/** The binding of the wheel pan script. Its payload is a horizontal delta in page CSS px. */
export const BROWSER_WHEEL_PAN_BINDING = "__openducktorWheelPan";

/**
 * Reports each horizontal wheel delta that the page did not use, once per frame: the page did not
 * cancel the wheel, and no element under the pointer can still scroll that way. An engine that
 * shows a page larger than its panel pans the panel by it. The script ignores a wheel that page
 * code dispatched, so a page cannot pan its panel.
 */
export const BROWSER_WHEEL_PAN_SCRIPT = `(() => {
  if (window !== window.top || globalThis.__odtWheelPanInstalled) return;
  globalThis.__odtWheelPanInstalled = true;
  const report = globalThis.${BROWSER_WHEEL_PAN_BINDING};
  if (typeof report !== "function") return;

  // The passive listener never delays the scroll of the page. It reads the scroll room before the
  // page scrolls, and the cancel state after every page listener ran.
  const WHEEL_LINE_PIXELS = 40;
  let pendingWheels = [];
  let wheelFrame = 0;
  const scrollsX = (element, style) => {
    if (element === document.scrollingElement) {
      return style.overflowX !== "hidden" && style.overflowX !== "clip";
    }
    return style.overflowX === "auto" || style.overflowX === "scroll" || style.overflowX === "overlay";
  };
  // An element with direction rtl starts at scrollLeft 0 and scrolls left to minus its room.
  const canScrollX = (event, deltaX) => {
    for (const node of event.composedPath()) {
      if (!(node instanceof Element)) continue;
      const room = node.scrollWidth - node.clientWidth;
      if (room <= 0) continue;
      const style = getComputedStyle(node);
      if (!scrollsX(node, style)) continue;
      const min = style.direction === "rtl" ? -room : 0;
      const left = node.scrollLeft;
      if (deltaX < 0 ? left - min > 1 : min + room - left > 1) return true;
    }
    return false;
  };
  const deltaXInPixels = (event) => {
    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) return event.deltaX * WHEEL_LINE_PIXELS;
    if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) return event.deltaX * innerWidth;
    return event.deltaX;
  };
  const flushWheels = () => {
    wheelFrame = 0;
    let deltaX = 0;
    for (const wheel of pendingWheels) {
      if (!wheel.event.defaultPrevented) deltaX += wheel.deltaX;
    }
    pendingWheels = [];
    if (deltaX === 0) return;
    try { report(String(deltaX)); } catch (error) {}
  };
  addEventListener("wheel", (event) => {
    if (!event.isTrusted || event.ctrlKey || event.deltaX === 0) return;
    const deltaX = deltaXInPixels(event);
    if (canScrollX(event, deltaX)) return;
    pendingWheels.push({ event, deltaX });
    if (wheelFrame === 0) wheelFrame = requestAnimationFrame(flushWheels);
  }, { passive: true });
})();`;
