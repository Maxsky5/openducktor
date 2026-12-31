import { useCallback, type RefObject } from "react";
import { CssPresenceList } from "@/components/ui/css-presence";
import { ProcessGroupSection } from "./process-group-section";
import { useProcessStops } from "./use-process-stops";
import type { ProcessGroupView } from "./processes-view";

export function RunnerGroups({
  runnerId,
  views,
  filter,
  instant,
  enterUrl,
  rankOf,
  filterRef,
  openUrl,
  failedRead,
}: {
  runnerId: string;
  views: ProcessGroupView[];
  filter: string;
  instant: boolean;
  enterUrl: string | null;
  rankOf: (entry: ProcessGroupView) => number;
  filterRef: RefObject<HTMLInputElement | null>;
  openUrl: (url: string, workspaceId: string) => void;
  failedRead: boolean;
}) {
  const stops = useProcessStops(runnerId);
  const { isOutdated } = stops;
  const isRowOutdated = useCallback(
    (row: Parameters<typeof isOutdated>[0]) => failedRead || isOutdated(row),
    [failedRead, isOutdated],
  );
  return (
    <CssPresenceList instant={instant}>
      {views.map((entry) => (
        <ProcessGroupSection
          key={entry.group.checkoutPath}
          view={entry}
          filter={filter}
          enterUrl={enterUrl}
          focused={rankOf(entry) === 0}
          // Other workspaces start folded. A filter opens every checkout.
          initiallyOpen={rankOf(entry) < 2}
          stoppingRefs={stops.stoppingRefs}
          isRowOutdated={isRowOutdated}
          onOpenUrl={(url) => openUrl(url, entry.group.workspaceId)}
          onStop={(group, rows, label) => {
            // The command folds away when it stops, so the filter takes the focus.
            filterRef.current?.focus();
            void stops.stop(group, rows, label);
          }}
        />
      ))}
    </CssPresenceList>
  );
}
