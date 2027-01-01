import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import type { AgentFileSearchResult } from "@openducktor/core";
import { useEffect, useRef, useState } from "react";

const SEARCH_DEBOUNCE_MS = 100;
const LOADING_INDICATOR_DELAY_MS = 500;

type FileSearchResults = {
  files: readonly AgentFileSearchResult[];
  error: string | null;
  /** The search of the current query runs. */
  isPending: boolean;
  /** The search runs for so long that the menu tells it. */
  isSlow: boolean;
};

type SettledSearch = {
  query: string;
  files: readonly AgentFileSearchResult[];
  error: string | null;
};

const NO_FILES: readonly AgentFileSearchResult[] = [];

/**
 * The files for the query of the `@` menu, or none for a null query. The files of the query before
 * stay until the next search ends, so the rows do not disappear at each key.
 */
export const useFileSearchResults = (
  query: string | null,
  searchFiles: (query: string) => Promise<AgentFileSearchResult[]>,
): FileSearchResults => {
  const [settled, setSettled] = useState<SettledSearch | null>(null);
  const [slowQuery, setSlowQuery] = useState<string | null>(null);
  const searchFilesRef = useRef(searchFiles);
  useEffect(() => {
    searchFilesRef.current = searchFiles;
  }, [searchFiles]);

  useEffect(() => {
    setSlowQuery(null);
    if (query === null) {
      setSettled(null);
      return;
    }
    let isCurrent = true;
    const loadingTimer = setTimeout(() => setSlowQuery(query), LOADING_INDICATOR_DELAY_MS);
    const settle = (outcome: Partial<SettledSearch>): void => {
      if (!isCurrent) return;
      clearTimeout(loadingTimer);
      setSettled((last) => ({ files: last?.files ?? NO_FILES, error: null, ...outcome, query }));
    };
    const searchTimer = setTimeout(() => {
      searchFilesRef.current(query).then(
        (files) => settle({ files }),
        (error) => settle({ error: errorMessage(error) }),
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      isCurrent = false;
      clearTimeout(loadingTimer);
      clearTimeout(searchTimer);
    };
  }, [query]);

  if (query === null) return { files: NO_FILES, error: null, isPending: false, isSlow: false };
  const isPending = settled?.query !== query;
  return {
    files: settled?.files ?? NO_FILES,
    error: isPending ? null : (settled?.error ?? null),
    isPending,
    isSlow: isPending && slowQuery === query,
  };
};
