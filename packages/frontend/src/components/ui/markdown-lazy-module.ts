import { useEffect, useSyncExternalStore } from "react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { createStore } from "zustand/vanilla";

export type LazyModuleState<T> =
  | { status: "loading" }
  | { status: "ready"; value: T }
  | { status: "failed"; message: string };

/**
 * A module that loads the first time that a view needs it. Each view reads the same state, so a
 * view that mounts after the load uses the module at once.
 */
export const createLazyModule = <T>(load: () => Promise<T>) => {
  const { getState, setState, subscribe } = createStore<LazyModuleState<T>>(() => ({
    status: "loading",
  }));
  let started = false;
  const start = (): void => {
    if (started) return;
    started = true;
    load().then(
      (value) => setState({ status: "ready", value }, true),
      (cause: unknown) => setState({ status: "failed", message: errorMessage(cause) }, true),
    );
  };
  /** The state of the module. The module starts to load when `needed` is true. */
  const useModule = (needed: boolean): LazyModuleState<T> => {
    useEffect(() => {
      if (needed) start();
    }, [needed]);
    return useSyncExternalStore(subscribe, getState, getState);
  };
  return { useModule, subscribe, getState };
};
