import type { WorkspaceRef } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { matchQuery, notifyManager, type QueryCache, useQueryClient } from "@tanstack/react-query";
import { memo, type ReactElement, useMemo, useSyncExternalStore } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Callout } from "@/ui/callout";
import { failedActiveSessionListFilters } from "./use-task-board";

function createHistorySource(cache: QueryCache, workspaceId: WorkspaceRef["workspaceId"]) {
  const filters = failedActiveSessionListFilters({ workspaceId });
  let failed = cache.find(filters);
  let error = failed?.state.error ?? null;

  return {
    read: () => error,
    subscribe: (onChange: () => void) => {
      const notify = notifyManager.batchCalls(onChange);
      const sync = () => {
        failed = cache.find(filters);
        const nextError = failed?.state.error ?? null;
        if (nextError === error) return;
        error = nextError;
        notify();
      };
      const unsubscribe = cache.subscribe(({ query }) => {
        if (
          query === failed ||
          (!failed && query.state.status === "error" && matchQuery(filters, query))
        ) {
          sync();
        }
      });
      sync();
      return unsubscribe;
    },
  };
}

/** One notice for failed session reads that a view observes in this workspace. */
export const BoardHistoryNotice = memo(function BoardHistoryNotice({
  workspaceId,
}: WorkspaceRef): ReactElement | null {
  const cache = useQueryClient().getQueryCache();
  const source = useMemo(() => createHistorySource(cache, workspaceId), [cache, workspaceId]);
  const error = useSyncExternalStore(source.subscribe, source.read);
  if (!error) return null;

  return (
    <View style={styles.notice}>
      <Callout
        tone="warning"
        title="Session history did not load"
        message={`${errorMessage(error)} Pull to refresh.`}
      />
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  notice: { paddingHorizontal: theme.space.md, paddingTop: theme.space.sm },
}));
