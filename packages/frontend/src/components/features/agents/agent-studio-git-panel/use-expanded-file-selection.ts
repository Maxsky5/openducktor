import { useCallback, useState } from "react";

/** Expanded diffs per Git context. Keys hold the list and the path, so refresh keeps open diffs. */
export function useExpandedFileSelection(contextKey: string) {
  const [state, setState] = useState<{ contextKey: string; files: Set<string> }>({
    contextKey,
    files: new Set(),
  });
  const files = state.contextKey === contextKey ? state.files : EMPTY_EXPANDED;
  const toggle = useCallback(
    (fileKey: string) =>
      setState((current) => {
        const next = new Set(current.contextKey === contextKey ? current.files : EMPTY_EXPANDED);
        if (!next.delete(fileKey)) next.add(fileKey);
        return { contextKey, files: next };
      }),
    [contextKey],
  );
  return { files, toggle };
}

const EMPTY_EXPANDED: ReadonlySet<string> = new Set();
