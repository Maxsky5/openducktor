import type { ReactElement, ReactNode } from "react";
import { useLocalHost } from "@/components/layout/host-connection";

/** The title, what must stay on for the Routines of the connected host, and the page layout. */
export function RoutinesPageFrame({
  action,
  children,
}: {
  action: ReactNode;
  children: ReactNode;
}): ReactElement {
  const isDesktopApp = useLocalHost() === "electron";
  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto [scrollbar-gutter:stable]">
      <div className="flex w-full flex-col gap-8 px-6 py-5">
        <header className="electron-titlebar-safe-area flex items-start justify-between gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h1 className="text-xl font-semibold tracking-tight">Routines</h1>
            <p className="text-sm text-muted-foreground">
              A Routine starts a session with your prompt at a set time.{" "}
              {isDesktopApp
                ? "Keep an OpenDucktor window open and the computer awake."
                : "Keep the OpenDucktor server on and its computer awake."}
            </p>
          </div>
          <div className="flex shrink-0 gap-2">{action}</div>
        </header>
        <div className="flex flex-col gap-4">{children}</div>
      </div>
    </div>
  );
}
