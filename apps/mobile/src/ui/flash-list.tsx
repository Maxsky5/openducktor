import type { FlashListProps, FlashListRef } from "@shopify/flash-list";
// oxlint-disable-next-line no-restricted-imports -- this wrapper is the one place that renders FlashList
import { FlashList as ShopifyFlashList } from "@shopify/flash-list";
import { type ReactElement, type Ref, useRef } from "react";

/**
 * The rows that the first render of a list adds in each pass. FlashList adds 2 rows in each pass
 * by default, and each pass is a render and a measure before the screen shows. This batch renders
 * the rows of the screen in one or two passes. FlashList renders only the rows in view, so a
 * larger batch renders no more rows.
 */
const FIRST_RENDER = { initialDrawBatchSize: 100 } as const;

/**
 * The FlashList of the app. Each list renders its first screen of rows in one or two passes.
 *
 * FlashList keeps its rows invisible until its first layout commits, and it calls `onLoad` only
 * at a later render of the list, which an idle list does not make. `onFirstLayout` runs once, in
 * the commit that shows the first rows.
 */
export function FlashList<T>({
  onFirstLayout,
  ...props
}: FlashListProps<T> & { ref?: Ref<FlashListRef<T>>; onFirstLayout?: () => void }): ReactElement {
  const laidOut = useRef(false);
  const commitFirstLayout = (): void => {
    props.onCommitLayoutEffect?.();
    if (laidOut.current) return;
    laidOut.current = true;
    onFirstLayout?.();
  };
  return (
    <ShopifyFlashList
      {...props}
      {...(onFirstLayout && { onCommitLayoutEffect: commitFirstLayout })}
      overrideProps={
        props.overrideProps ? { ...FIRST_RENDER, ...props.overrideProps } : FIRST_RENDER
      }
    />
  );
}
