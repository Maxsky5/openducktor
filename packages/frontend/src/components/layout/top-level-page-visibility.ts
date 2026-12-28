import { createContext, useContext } from "react";

const TopLevelPageActiveContext = createContext(true);

export const TopLevelPageActiveProvider = TopLevelPageActiveContext.Provider;

/** True while the owning top-level route page is active in the app shell. */
export function useTopLevelPageActive(): boolean {
  return useContext(TopLevelPageActiveContext);
}
