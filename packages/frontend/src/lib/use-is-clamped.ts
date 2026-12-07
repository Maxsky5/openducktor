import { type RefCallback, useLayoutEffect, useState } from "react";

/** The element to measure, and whether it shows less than all of its text. */
type ClampMeasure = { ref: RefCallback<HTMLElement>; isClamped: boolean };

/**
 * Whether the clamped element shows less than all of its text. It measures again when the text or
 * the width of the element changes.
 */
export const useIsClamped = (text: string): ClampMeasure => {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [isClamped, setClamped] = useState(false);
  useLayoutEffect(() => {
    if (!element) return;
    const measure = (): void => setClamped(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, text]);
  return { ref: setElement, isClamped };
};
