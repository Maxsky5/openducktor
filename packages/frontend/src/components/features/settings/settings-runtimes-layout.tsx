import type { ReactElement, ReactNode } from "react";

/** The place of the runtime list, below the runner that owns the runtimes. */
export const RUNTIMES_LIST_CLASS_NAME = "row-start-2 lg:col-start-1";
/** The place of the content beside the column. */
export const RUNTIMES_PANE_CLASS_NAME =
  "row-start-3 min-h-0 min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1";

/**
 * The columns of Agent runtimes. The runner stays at the top of the runtime column while its
 * settings load and while it is offline, so the control keeps its place and its focus.
 */
export function SettingsRuntimesLayout({
  runnerPicker,
  children,
}: {
  runnerPicker: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="settings-runtimes settings-split grid h-full min-h-0 min-w-0 grid-cols-1 grid-rows-[auto_auto_minmax(0,1fr)] lg:grid-cols-[240px_minmax(0,1fr)] lg:grid-rows-[auto_minmax(0,1fr)]">
      <div
        aria-hidden
        className="hidden border-r border-border bg-pane lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:block"
      />
      {runnerPicker ? (
        <div className="row-start-1 min-w-0 border-b border-border p-2 max-lg:bg-pane lg:col-start-1 lg:mx-3 lg:px-0 lg:py-2.5">
          {runnerPicker}
        </div>
      ) : null}
      {children}
    </div>
  );
}
