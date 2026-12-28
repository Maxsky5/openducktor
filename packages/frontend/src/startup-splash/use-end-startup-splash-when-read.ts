import { type Query, notifyManager, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useRequiredContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { repositoryGitProviderContextQueryKeys } from "@openducktor/frontend-core/queries/git-provider-context";
import { runtimeCatalogQueryKeys } from "@openducktor/frontend-core/queries/runtime-catalog";
import { WorkspaceActivityContext } from "@openducktor/frontend-core/workspace-activity/workspace-activity-context";
import { endOpenDucktorStartupSplashHold, isOpenDucktorStartupSplashHeld } from "./runtime";

/** Slow first reads that draw nothing on the page. A read that is not here only keeps the splash longer. */
const READS_BEHIND_THE_PAGE: ReadonlySet<unknown> = new Set([
  runtimeCatalogQueryKeys.all[0],
  repositoryGitProviderContextQueryKeys.all[0],
]);

// A disabled read is pending and idle. A read that waits for the host is pending and paused.
const isFirstRead = ({ queryKey, state }: Query): boolean =>
  state.status === "pending" &&
  state.fetchStatus !== "idle" &&
  !READS_BEHIND_THE_PAGE.has(queryKey[0]);

/**
 * Ends the minimum time of the startup splash when the page is complete: its own data is loaded
 * (`isPageLoading` is false), and React drew the first reads and the first live status of each workspace. A
 * failed read also counts. Only a page that draws nothing late from another source, such as a lazy
 * module or a transcript, can use it. On the other pages, the splash leaves at its minimum time.
 */
export const useEndStartupSplashWhenRead = (isPageLoading: boolean): void => {
  const queryClient = useQueryClient();
  const activity = useRequiredContext(WorkspaceActivityContext, "useEndStartupSplashWhenRead");
  useEffect(() => {
    if (isPageLoading || !isOpenDucktorStartupSplashHeld()) return;
    const cache = queryClient.getQueryCache();
    let active = true;
    let frame = 0;
    const endWhenRead = (): void => {
      if (cache.findAll({ predicate: isFirstRead }).length > 0) return;
      const live = activity.getSessionLiveSnapshot().statesByWorkspaceId;
      const states = [...live.values()].flatMap((byRunner) => [...byRunner.values()]);
      if (states.some(({ kind }) => kind === "unknown")) return;
      stop();
      endOpenDucktorStartupSplashHold();
    };
    // The reader of a long task list starts its reads one frame after it renders, so the check needs
    // one full frame without a cache change.
    const checkAfterPaint = (): void => {
      if (!active) return;
      // The minimum time ended first, so nothing is left to do.
      if (!isOpenDucktorStartupSplashHeld()) return stop();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(endWhenRead);
      });
    };
    // The notify queue renders the read data later, so a pending check must not see the data before
    // the page draws it. The new frames start after that render.
    const stopReads = cache.subscribe(() => {
      cancelAnimationFrame(frame);
      notifyManager.schedule(checkAfterPaint);
    });
    const stopLive = activity.subscribe(checkAfterPaint);
    const stop = (): void => {
      active = false;
      stopReads();
      stopLive();
      cancelAnimationFrame(frame);
    };
    checkAfterPaint();
    return stop;
  }, [activity, isPageLoading, queryClient]);
};
