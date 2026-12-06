/** A highlight of the fake CSS Custom Highlight API. It keeps its ranges. */
export class FakeHighlight {
  readonly ranges: Range[];
  constructor(...ranges: Range[]) {
    this.ranges = ranges;
  }
}

/**
 * Installs a fake CSS Custom Highlight API, which happy-dom does not have. It returns the
 * highlights by name, and `restore` puts the globals back.
 */
export const installFakeHighlights = () => {
  const originals = {
    CSS: Object.getOwnPropertyDescriptor(globalThis, "CSS"),
    Highlight: Object.getOwnPropertyDescriptor(globalThis, "Highlight"),
  };
  const highlights = new Map<string, FakeHighlight>();
  Object.defineProperty(globalThis, "Highlight", { configurable: true, value: FakeHighlight });
  Object.defineProperty(globalThis, "CSS", { configurable: true, value: { highlights } });
  return {
    highlights,
    restore: () => {
      for (const [name, descriptor] of Object.entries(originals)) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    },
  };
};

/** The text of each marked range, in highlight order. */
export const markedText = (highlights: Map<string, FakeHighlight>): string[] =>
  [...highlights.values()].flatMap((highlight) => highlight.ranges.map(String));
