import { createContext } from "react";

/** The text that a source root renders: Markdown, or plain text in a `<pre>`. */
export type CitationSourceContent = { format: "markdown" | "text"; value: string };

/** A source root on the page. */
type CitationRootEntry = {
  element: HTMLElement;
  /**
   * The text that the root renders now. A streamed reply changes its text on each token, so the
   * root does not report again for a new text. It calls `reportContent` instead.
   */
  readContent: () => CitationSourceContent;
};

/**
 * The source roots of one surface, such as a transcript or the Artifacts tab, by source key. A
 * root reports itself here, so Comment can read its text and a citation jump can mark it.
 */
export type CitationSourceRegistry = {
  /** A null entry removes the root. */
  reportRoot: (key: string, entry: CitationRootEntry | null) => void;
  readRoot: (key: string) => CitationRootEntry | null;
  /** The reported roots, by source key. The map changes only when a root comes or goes. */
  listRoots: () => ReadonlyMap<string, CitationRootEntry>;
  /** Calls `listener` after each change of the reported roots. */
  subscribeRoots: (listener: () => void) => () => void;
  /** Tells the content listeners that the text of a root changed. */
  reportContent: (key: string) => void;
  /** Calls `listener` with the key of each root whose text changes. */
  subscribeContent: (listener: (key: string) => void) => () => void;
};

/** A registry. `onReport` runs after a root reports itself. */
export const createCitationSourceRegistry = (
  onReport: (key: string) => void = () => {},
): CitationSourceRegistry => {
  let roots = new Map<string, CitationRootEntry>();
  const listeners = new Set<() => void>();
  const contentListeners = new Set<(key: string) => void>();
  return {
    reportRoot: (key, entry) => {
      roots = new Map(roots);
      if (entry === null) roots.delete(key);
      else roots.set(key, entry);
      for (const listener of listeners) listener();
      if (entry !== null) onReport(key);
    },
    readRoot: (key) => roots.get(key) ?? null,
    listRoots: () => roots,
    subscribeRoots: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    reportContent: (key) => {
      for (const listener of contentListeners) listener(key);
    },
    subscribeContent: (listener) => {
      contentListeners.add(listener);
      return () => contentListeners.delete(listener);
    },
  };
};

export const CitationSourceRegistryContext = createContext<CitationSourceRegistry | null>(null);
