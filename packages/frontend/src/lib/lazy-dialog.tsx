import { type ComponentType, type ReactElement, useEffect, useState } from "react";

type LazyDialog<Props> = {
  Dialog: (props: Props) => ReactElement | null;
  /** Loads the chunk before the first open, so the dialog shows in its first frame. */
  preload: () => Promise<void>;
};

/**
 * A dialog in its own chunk. A start does not read the code of a dialog that most visits never open.
 * It does not suspend: React shows a Suspense fallback for at least 300 ms, also when the chunk
 * loads faster.
 */
export function lazyDialog<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
): LazyDialog<Props> {
  let loaded: ComponentType<Props> | undefined;
  const preload = async (): Promise<void> => {
    loaded ??= await load();
  };
  return {
    preload,
    Dialog: (props) => {
      const [Component, setComponent] = useState(() => loaded);
      useEffect(() => {
        if (Component) return;
        let active = true;
        const show = (read: () => ComponentType<Props> | undefined): void => {
          if (active) setComponent(read);
        };
        preload().then(
          () => show(() => loaded),
          // The error boundary of the app shows a chunk that cannot load.
          (cause: unknown) =>
            show(() => {
              throw cause;
            }),
        );
        return () => {
          active = false;
        };
      }, [Component]);
      return Component ? <Component {...props} /> : null;
    },
  };
}
