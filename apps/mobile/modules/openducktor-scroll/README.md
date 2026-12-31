# OpenDucktor scroll

This local Android Expo module makes a scroll view redraw in the frame of each scroll and records a row before FlashList reuses its cell.
Expo autolinking finds the module in `apps/mobile/modules`.

## Why

Fabric mounts view changes in a frame callback.
`View.scrollTo` asks for the redraw of the scroll view on the next frame, but a layout change of the same mount draws in the current frame.
A list that keeps a row in place after a layout change, such as a `maintainVisibleContentPosition` correction, scrolls in the same mount as the new row positions.
Without this module, the rows show one frame at the wrong place.

## API

`index.ts` exports `redrawOnScroll(viewTag)`.
Call it once with the view tag of a native scroll view.
Fabric reports the layout of a view before it mounts the view, so a view that is not mounted yet gets the redraw after the next mount.

`RowPicture` takes the native `sourceTag` of the row content and the measured height of the cell.
Mount it while the source still shows the departing row.
It records the drawing commands in an Android `Picture` so the exit animation does not have to mount a second set of text and icon views.
The picture stays in memory only for the life of the view.
Rebuild the Android app after a change to the native module.

## Platforms

The module is for Android only.
iOS draws a scroll and the layout changes of the same mount in the same frame.
