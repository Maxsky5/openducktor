import { type ComponentType, type ReactElement, useEffect, useState } from "react";

type LazyDialog<Props> = {
  Dialog: (props: Props) => ReactElement | null;
  /** Loads the chunk before the first open, so the dialog shows in its first frame. */
  preload: () => Promise<void>;
};

type DialogChunk<Props> = {
  /** Undefined until the chunk loads. */
  dialog: ComponentType<Props> | undefined;
  load: () => Promise<void>;
};

/** The dialog of a chunk, in the first render when the chunk is loaded. */
function useDialogChunk<Props extends object>(
  chunk: DialogChunk<Props>,
): ComponentType<Props> | undefined {
  const [Component, setComponent] = useState(() => chunk.dialog);
  useEffect(() => {
    if (Component) return;
    let active = true;
    const show = (read: () => ComponentType<Props> | undefined): void => {
      if (active) setComponent(read);
    };
    chunk.load().then(
      () => show(() => chunk.dialog),
      // The error boundary of the app shows a chunk that cannot load.
      (cause: unknown) =>
        show(() => {
          throw cause;
        }),
    );
    return () => {
      active = false;
    };
  }, [chunk, Component]);
  return Component;
}

/**
 * A dialog in its own chunk. A start does not read the code of a dialog that most visits never open.
 * It does not suspend: React shows a Suspense fallback for at least 300 ms, also when the chunk
 * loads faster.
 */
export function lazyDialog<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
): LazyDialog<Props> {
  const chunk: DialogChunk<Props> = {
    dialog: undefined,
    load: async () => {
      chunk.dialog ??= await load();
    },
  };
  return {
    preload: chunk.load,
    Dialog: (props) => {
      const Component = useDialogChunk(chunk);
      return Component ? <Component {...props} /> : null;
    },
  };
}
