import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Whether the content of a toast stack is taller than its `maxHeight`. The height stays in a ref,
 * so a card that animates its height renders the stack again only when it crosses the limit.
 */
export function useStackOverflow(maxHeight: number) {
  const contentHeight = useRef(0);
  const [overflows, setOverflows] = useState(false);
  // The window or the room of the stack changed. The content keeps its height.
  useEffect(() => {
    setOverflows(contentHeight.current > maxHeight);
  }, [maxHeight]);
  const onContentSizeChange = useCallback(
    (_width: number, height: number) => {
      contentHeight.current = height;
      setOverflows(height > maxHeight);
    },
    [maxHeight],
  );
  return { overflows, onContentSizeChange };
}
