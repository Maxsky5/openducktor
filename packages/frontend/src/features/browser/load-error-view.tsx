import type { BrowserTabError } from "@openducktor/contracts";
import { type ReactElement, useRef } from "react";
import { ShortcutScope } from "@/features/shortcuts/shortcut-controls";
import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";
import { useShellPlatform } from "@/lib/shell-platform";
import { BrowserLoadErrorView } from "./components/browser-load-error-view";
import { reportBrowserFailure } from "./report-browser-failure";

/** The view that replaces a page that could not load. */
export function LoadErrorView({
  error,
  reload,
  openExternal,
}: {
  error: BrowserTabError;
  reload: () => Promise<void>;
  /** Opens the page in the system browser, when its URL alone does not find it. */
  openExternal?: () => Promise<void>;
}): ReactElement {
  const root = useRef<HTMLDivElement>(null);
  const { openExternalUrl } = useShellPlatform();
  const openSite = () => {
    void (openExternal?.() ?? openExternalUrl(error.url)).catch(
      reportBrowserFailure("Could not open the page in the browser"),
    );
  };
  const shortcutOwner = useLocalShortcuts(root, [
    { id: "browser-external" as const, run: openSite },
  ]);
  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <div ref={root} className="flex h-full flex-col">
        <BrowserLoadErrorView
          error={error}
          onReload={() => void reload().catch(reportBrowserFailure("Could not reload the page"))}
          onOpenSite={openSite}
        />
      </div>
    </ShortcutScope>
  );
}
