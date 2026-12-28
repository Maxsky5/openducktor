import { createCachedLoader } from "@/lib/lazy-view";

export const terminalViewportLoader = createCachedLoader("terminal", () =>
  import("./terminal-viewport").then((module) => ({ default: module.TerminalViewport })),
);
