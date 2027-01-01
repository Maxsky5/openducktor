import type { BrowserTabSummary } from "@openducktor/contracts";
import type { ReactElement } from "react";
import { boxInArea, windowPageWidth } from "./browser-page-geometry";
import { useBrowserPagePan } from "./browser-page-pans";
import type { ElectronBrowserRuntime } from "./browser-runtime";
import { BrowserSelectionCommentBox } from "./browser-selection-comment-box";
import { BrowserPickerOverlay } from "./components/browser-picker-overlay";
import type { useBrowserPicker } from "./use-browser-picker";

/**
 * The element picker and the comment box of its selection over a page. The picker works in the
 * page area, and the host finds elements from the top-left corner of the page, which sits at minus
 * the pan. Only this layer follows the pan, and it mounts only while the picker is in use.
 */
export function BrowserPickerLayer({
  tab,
  runtime,
  picker,
  ownerKey,
  bounds,
}: {
  tab: BrowserTabSummary;
  runtime: Pick<ElectronBrowserRuntime, "pans">;
  picker: ReturnType<typeof useBrowserPicker>;
  ownerKey: string | null;
  /** The size of the overlay host, for the place of the comment box. */
  bounds: { width: number; height: number };
}): ReactElement {
  const zoomFactor = runtime.pans.zoomFactor();
  const pan = useBrowserPagePan(runtime.pans, tab.tabId);
  return (
    <PagePicker
      tab={tab}
      picker={picker}
      ownerKey={ownerKey}
      bounds={bounds}
      pan={pan}
      zoomFactor={zoomFactor}
    />
  );
}
export function PagePicker({
  tab,
  picker,
  ownerKey,
  bounds,
  pan = { x: 0, y: 0 },
  zoomFactor = 1,
}: {
  tab: BrowserTabSummary;
  picker: ReturnType<typeof useBrowserPicker>;
  ownerKey: string | null;
  bounds: { width: number; height: number };
  pan?: { x: number; y: number };
  zoomFactor?: number;
}) {
  const toPage = (x: number, y: number, areaWidth: number) => ({
    x: x + pan.x,
    y: y + pan.y,
    width: windowPageWidth(tab.fitSize ?? tab.viewport, zoomFactor, areaWidth),
  });
  const { state } = picker;
  const shownSelection = state.selection.map((element) => ({
    ...element,
    box: boxInArea(element.box, pan),
  }));
  return (
    <>
      {/* While the picker is on, the page shows as its snapshot under the picker. */}
      {state.active ? (
        <BrowserPickerOverlay
          target={state.target && { ...state.target, box: boxInArea(state.target.box, pan) }}
          selected={shownSelection.map((element) => element.box)}
          onPointerMove={(x, y, width) => {
            const point = toPage(x, y, width);
            picker.hover(point.x, point.y, point.width);
          }}
          onPick={(shiftKey, x, y, width) => {
            const point = toPage(x, y, width);
            picker.pick(shiftKey, point.x, point.y, point.width);
          }}
          onCancel={picker.stop}
        />
      ) : null}
      {shownSelection.length > 0 && ownerKey !== null ? (
        <BrowserSelectionCommentBox
          runnerId={tab.runnerId}
          tabId={tab.tabId}
          ownerKey={ownerKey}
          selection={shownSelection}
          bounds={bounds}
          onDone={picker.clearSelection}
        />
      ) : null}
    </>
  );
}
