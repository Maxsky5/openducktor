import { useCallback, useState } from "react";
import type { SessionsScreenState } from "./session-list-model";

/**
 * Whether the Sessions skeleton shows. It stays over a list that replaces it until the list shows
 * its first rows (`markListDrawn`), so no frame shows the header and the footer without rows.
 */
export const useSkeletonCover = (state: SessionsScreenState) => {
  const [previousState, setPreviousState] = useState(state);
  const [coveringList, setCoveringList] = useState(false);
  if (state !== previousState) {
    setPreviousState(state);
    setCoveringList(previousState === "loading" && state === "list");
  }
  const markListDrawn = useCallback(() => setCoveringList(false), []);
  return { skeletonShows: state === "loading" || coveringList, markListDrawn };
};
