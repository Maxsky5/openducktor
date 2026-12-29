import type { GitFileDiff } from "@openducktor/contracts";
import { memo, type ReactElement, useCallback, useMemo, useState } from "react";
import { PierreDiffPreloader } from "@/components/features/agents/pierre-diff-viewer";
import { PRELOAD_DIFF_LIMIT } from "./constants";
import { buildDiffPreloadEntries } from "./diff-preload-queue-model";

type DiffPreloadQueueProps = {
  fileDiffs: GitFileDiff[];
  expandedFiles: ReadonlySet<string>;
};

export const DiffPreloadQueue = memo(function DiffPreloadQueue({
  fileDiffs,
  expandedFiles,
}: DiffPreloadQueueProps): ReactElement | null {
  const preloadEntries = useMemo(
    () => buildDiffPreloadEntries(fileDiffs, expandedFiles, PRELOAD_DIFF_LIMIT),
    [expandedFiles, fileDiffs],
  );
  const [progress, setProgress] = useState(() => ({ entries: preloadEntries, index: 0 }));
  const index = progress.entries === preloadEntries ? progress.index : 0;
  if (progress.entries !== preloadEntries) {
    setProgress({ entries: preloadEntries, index: 0 });
  }
  const onComplete = useCallback(() => {
    setProgress((current) =>
      current.entries === preloadEntries && current.index === index
        ? { ...current, index: index + 1 }
        : current,
    );
  }, [index, preloadEntries]);
  const entry = preloadEntries[index];

  if (!entry) {
    return null;
  }

  return (
    <PierreDiffPreloader
      key={`preload:${entry.file}`}
      patch={entry.diff}
      filePath={entry.file}
      onComplete={onComplete}
    />
  );
});
