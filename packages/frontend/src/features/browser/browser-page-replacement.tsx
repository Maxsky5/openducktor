import { answerBrowserPrompt } from "@openducktor/frontend-core/browser/browser-prompts";
import { ShortcutScope } from "@/features/shortcuts/shortcut-controls";
import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";
import { useRef } from "react";
import {
  type BrowserEngineState,
  type BrowserTabSummary,
  browserEngineNotReadyMessage,
} from "@openducktor/contracts";
import { AppWindow, MonitorX } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { toast } from "sonner";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import type { HostClient } from "@openducktor/host-client";
import type { BrowserFrameBridge } from "@/lib/shell-bridge";
import { useShellPlatform } from "@/lib/shell-platform";
import { BROWSER_TABS_NEED_LOCAL_APP } from "./browser-frame-display";
import { BrowserCertificateView } from "./components/browser-certificate-view";
import type { BrowserPromptOf } from "./components/browser-component-types";
import { BrowserLoadErrorView } from "./components/browser-load-error-view";
import { BrowserPopupWindowPlaceholder } from "./components/browser-popup-window-placeholder";
import { BrowserStateView } from "./components/browser-state-view";

/** The view that replaces the iframe of a web runner tab, or null when the page shows. */
export const frameReplacement = (
  tab: BrowserTabSummary,
  frames: BrowserFrameBridge | null,
  reload: () => Promise<void>,
): ReactNode => {
  if (frames === null) {
    return (
      <BrowserStateView icon={MonitorX} tone="neutral" title="This app cannot show pages">
        <p>{BROWSER_TABS_NEED_LOCAL_APP}</p>
      </BrowserStateView>
    );
  }
  return tab.error ? <LoadErrorView error={tab.error} reload={reload} /> : null;
};

/**
 * The view that replaces the page, or null when the page shows. The page surface hides while
 * this view shows, so the view never sits under a page.
 */
export const pageReplacement = (
  client: HostClient,
  tab: BrowserTabSummary,
  engine: BrowserEngineState | null,
  reload: () => Promise<void>,
): ReactNode => {
  if (engine !== null && engine.kind !== "ready") {
    return (
      <BrowserStateView icon={AppWindow} tone="neutral" title="No window can show this page">
        <p>{browserEngineNotReadyMessage(engine)}</p>
      </BrowserStateView>
    );
  }
  // A saved tab gets its page when the panels start it.
  if (!tab.started && tab.error === null) {
    return (
      <p
        role="status"
        className="flex h-full items-center justify-center text-sm text-muted-foreground"
      >
        Opening the page...
      </p>
    );
  }
  if (tab.surface === "popup_window") {
    return (
      <BrowserPopupWindowPlaceholder
        title={tab.title}
        onShowWindow={() =>
          client
            .browserPopupWindowShow({ runnerId: tab.runnerId, tabId: tab.tabId })
            .catch(reportBrowserFailure("Could not show the popup window"))
        }
      />
    );
  }
  const certificate = tab.prompts.find(
    (prompt): prompt is BrowserPromptOf<"certificate"> => prompt.kind === "certificate",
  );
  if (certificate) {
    const answer = (proceed: boolean) =>
      answerBrowserPrompt(client, tab, certificate.promptId, { kind: "certificate", proceed });
    return (
      <BrowserCertificateView
        prompt={certificate}
        onProceed={() => answer(true)}
        onBack={() => answer(false)}
      />
    );
  }
  return tab.error ? <LoadErrorView error={tab.error} reload={reload} /> : null;
};

export function LoadErrorView({
  error,
  reload,
  openExternal,
}: {
  error: NonNullable<BrowserTabSummary["error"]>;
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

/** Shows a failed browser action as an error toast. */
export const reportBrowserFailure = (title: string) => (cause: unknown) => {
  toast.error(title, { description: errorMessage(cause) });
};
