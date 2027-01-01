type Size = { width: number; height: number };

/** The image fits the area width before the WebView applies the new zoom. */
export function clampBrowserPan(
  area: Size,
  picture: Size,
  zoom: number,
  left: number,
  top: number,
  focusY?: number,
) {
  const width = area.width * zoom;
  const height = (width * picture.height) / picture.width;
  // Keep the tap and the line below it above the keyboard without resizing the shared tab.
  if (focusY !== undefined) top -= Math.max(0, focusY + 32 - area.height);
  return {
    left: Math.min(0, Math.max(area.width - width, left)),
    top: Math.min(0, Math.max(area.height - height, top)),
  };
}
