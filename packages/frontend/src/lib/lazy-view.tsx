import { type ComponentType, lazy, type ReactElement, useState } from "react";

/** The code of a view that has its own chunk. */
export type CachedLoader<Module> = {
  /** Loads the module once. A failed load is not kept, so the next call loads again. */
  load(): Promise<Module>;
  /** The module of a load that finished, or undefined. */
  loaded(): Module | undefined;
  /** Starts the load before the view opens. After a failure, the view loads again when it opens. */
  preload(): void;
};

export function createCachedLoader<Module>(
  viewName: string,
  loadModule: () => Promise<Module>,
): CachedLoader<Module> {
  let loadedModule: Module | undefined;
  let cachedLoad: Promise<Module> | null = null;
  const load = (): Promise<Module> => {
    cachedLoad ??= loadModule()
      .then((module) => {
        loadedModule = module;
        return module;
      })
      .catch((error) => {
        cachedLoad = null;
        throw error;
      });
    return cachedLoad;
  };
  return {
    load,
    loaded: () => loadedModule,
    preload: () => {
      load().catch((error) => {
        console.error(`[view-preload] Failed to preload the ${viewName}.`, error);
      });
    },
  };
}

/**
 * A view that suspends until its code is ready. A `lazy` component suspends on its first render
 * even when its code is ready, and React then keeps the fallback for at least 300 ms. So a view
 * with loaded code renders directly.
 */
export function createLazyView<Props extends object>(
  loader: CachedLoader<{ default: ComponentType<Props> }>,
): ComponentType<Props> {
  const SuspendingView = lazy(loader.load);

  return function LazyView(props: Props): ReactElement {
    // The mounted view keeps its component. A change of the component type would mount it again.
    const [View] = useState(() => loader.loaded()?.default ?? SuspendingView);
    return <View {...props} />;
  };
}
