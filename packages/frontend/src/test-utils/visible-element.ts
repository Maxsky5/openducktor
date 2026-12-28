import { spyOn } from "bun:test";

/** Gives an element one client rectangle, as a visible element has. The test DOM has no layout. */
export const mockVisible = (element: Element, rect = new DOMRect()) =>
  spyOn(element, "getClientRects").mockReturnValue({
    0: rect,
    length: 1,
    item: () => rect,
    [Symbol.iterator]: () => [rect][Symbol.iterator](),
  });
