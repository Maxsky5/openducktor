import { toast } from "sonner";
import { createListeners } from "@openducktor/frontend-core/lib/listeners";
import { loopbackLink } from "@openducktor/frontend-core/browser/browser-links";
import { openLink, systemLink } from "@/lib/link-open";
import { useBrowserLinkSource } from "@/lib/use-browser-link-source";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  sameBrowserPageSize,
  type BrowserNavigation,
  type RunnerSummary,
  type BrowserTabSummary,
  type BrowserViewServerMessage,
  type BrowserServerMessage,
} from "@openducktor/contracts";
import { useHostConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { useHostConnectionState } from "@openducktor/frontend-core/connection/use-host-connection-state";
import {
  livePageStatus,
  browserUnavailable,
  type BrowserViewInput,
} from "@openducktor/frontend-core/browser/browser-view";
import { useBrowserView } from "@openducktor/frontend-core/browser/use-browser-view";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import { useBrowserAnnotations } from "@/features/browser-annotations";
import { downloadFile } from "@/features/file-actions/file-download";
import { useShellPlatform } from "@/lib/shell-platform";
import { Button } from "@/components/ui/button";
import { BrowserToolbar } from "./components/browser-toolbar";
import { BrowserDownloadsMenu } from "./components/browser-downloads-menu";
import { BrowserTabPromptBars, BrowserTabPromptOverlays } from "./browser-tab-prompts";
import { AnnotationListContent } from "./browser-tab-annotations";
import { useDeviceTabs } from "./device-tabs";
import { showsBrowserNewTab, useNewTabPage } from "./use-new-tab-page";
import type { BrowserTabContentProps } from "./browser-tab-content";
import {
  useBrowserChannelStatus,
  useBrowserEngineState,
  useBrowserRuntime,
} from "./browser-runtime";
import { pageReplacement, reportBrowserFailure } from "./browser-page-replacement";
import { useBrowserPicker } from "./use-browser-picker";
import { PagePicker } from "./browser-picker-layer";
import { useBrowserAnchors } from "./use-browser-anchors";
import type { BrowserChannelListener, BrowserChannelStatus } from "./browser-channel";
import { bindPageInput } from "./live-page-input";

function viewChannel() {
  const listeners = new Set<BrowserChannelListener>();
  const statusListeners = createListeners();
  let send: ((message: BrowserViewInput) => void) | null = null;
  return {
    status: (): BrowserChannelStatus => (send ? "connected" : "disconnected"),
    onStatus: statusListeners.subscribe,
    subscribe(fn: BrowserChannelListener) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    receive(message: BrowserServerMessage) {
      for (const fn of listeners) fn(message);
    },
    set(next: typeof send) {
      send = next;
      statusListeners.notify();
    },
    send(message: BrowserViewInput) {
      send?.(message);
    },
  };
}

export function LiveTabContent({
  tab,
  isShown,
  addressFocusRequest,
}: BrowserTabContentProps & { tab: BrowserTabSummary }) {
  const host = useHostConnection();
  const source = useBrowserLinkSource(tab.runnerId, tab.owner.workspaceId);
  const local = loopbackLink(tab.url);
  const { openExternalUrl, resolveMediaSource } = useShellPlatform();
  /** Opens a dev page in a new tab that this computer renders. */
  const preview =
    useDeviceTabs() && ((url: string) => openLink(url, "app", openExternalUrl, source));
  const openExternal = useOpenExternalPage(tab, source);
  const { blocked, showing, navigate, replacement, status, restart, view } = useLivePage(
    tab,
    isShown,
    preview,
  );
  const { annotations, ownerKey } = useBrowserAnnotations(tab.owner);
  const { runnerId, tabId } = tab;
  const { channel, accepts, size, keyboard, area, canvas, addressFocus, setViewport } = view;
  const toggle = useCallback(
    (enabled: boolean) => channel.send({ type: "picker", enabled }),
    [channel],
  );
  const connected = useBrowserChannelStatus(channel) === "connected";
  const picker = useBrowserPicker(channel, runnerId, tabId, showing && connected, toggle);
  const anchors = useBrowserAnchors(channel, tabId, showing, tab.url, annotations);
  const enter = () => keyboard.current?.focus({ preventScroll: true });
  return (
    <div data-testid="browser-tab-view" className="flex h-full min-h-0 flex-col">
      <div inert={!tab.live || !!blocked}>
        <BrowserToolbar
          tab={tab}
          addressFocusRequest={addressFocusRequest + addressFocus}
          onFocusPage={enter}
          onAddressLoad={enter}
          onNavigate={navigate}
          tools={{
            supportsDevTools: false,
            openExternal,
            preview:
              local && preview
                ? () => {
                    void preview(local).catch(
                      reportBrowserFailure("Could not open the local preview"),
                    );
                  }
                : undefined,
            devToolsOpen: false,
            onToggleDevTools: () => {},
            siteMenuContent: null,
            onSetShared: async (shared) => {
              await host.client.browserTabSetShared({ runnerId, tabId, shared });
            },
            onSetViewport: setViewport,
            downloadsContent: tab.downloads.length ? (
              <BrowserDownloadsMenu
                save
                downloads={tab.downloads}
                onReveal={(id) => {
                  const file = tab.downloads.find((d) => d.downloadId === id)?.file;
                  if (file)
                    void downloadFile(
                      { runnerId, file, scope: { kind: "local" } },
                      { host: host.client, resolveMediaSource },
                    );
                }}
              />
            ) : null,
            pickerActive: picker.state.active,
            onTogglePicker: () => {
              if (accepts) picker.toggle();
            },
            annotationCount: annotations.filter((a) => a.status === "pending").length,
            annotationsContent: ownerKey ? (
              <AnnotationListContent
                ownerKey={ownerKey}
                annotations={annotations}
                anchors={anchors}
              />
            ) : null,
          }}
        />
      </div>
      <BrowserTabPromptBars tab={tab} bridge={null} />
      <div className="relative min-h-0 flex-1 bg-card">
        <div className="absolute inset-0 overflow-auto" ref={area} inert={!!status}>
          {replacement}
          <div className="relative" hidden={!!replacement} style={size}>
            <canvas ref={canvas} className="block h-full w-full" aria-label="Live page" />
            <textarea
              ref={keyboard}
              disabled={!accepts}
              aria-label="Live page keyboard. Press F6 to leave."
              className="absolute left-0 top-0 size-px opacity-0"
            />
            {annotations.map((a) => {
              const box = anchors.boxes.get(a.id);
              return box ? (
                <button
                  type="button"
                  className="absolute size-5 rounded-full bg-primary text-xs text-primary-foreground"
                  key={a.id}
                  style={{ left: box.x, top: box.y }}
                  onClick={() => anchors.reveal(a.id)}
                >
                  {a.number}
                </button>
              ) : null;
            })}
            {picker.state.active || picker.state.selection.length ? (
              <PagePicker tab={tab} picker={picker} ownerKey={ownerKey} bounds={size} />
            ) : null}
          </div>
          <BrowserTabPromptOverlays tab={tab} keyboard={keyboard} />
        </div>
        {status && (
          <div role="status" className="absolute inset-0 flex overflow-auto bg-background/60 p-4">
            <div className="m-auto flex max-w-sm flex-col items-center gap-3 rounded-lg border border-border bg-card p-4 text-center text-sm text-card-foreground shadow-sm">
              <p className="text-balance wrap-anywhere">{status.message}</p>
              {status.retry ? <Button onClick={restart}>Retry</Button> : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function useLivePage(
  tab: BrowserTabSummary,
  isShown: boolean,
  preview: ((url: string) => Promise<void>) | null,
) {
  const host = useHostConnection();
  const runtime = useBrowserRuntime();
  const engine = useBrowserEngineState();
  const connection = useHostConnectionState();
  const { runnerId, tabId } = tab;
  const runner = useRunners().data?.runners.find((r) => r.runnerId === runnerId);

  const unavailable = runner ? browserUnavailable(host, runner) : "Select the runner again.";
  const [onDevice, setOnDevice] = useState(true);
  const choice =
    preview && showsBrowserNewTab(tab) && tab.createdBy === "user" && !tab.shared
      ? { onDevice, setOnDevice }
      : undefined;
  const navigate = (navigation: BrowserNavigation) => {
    if (navigation.kind === "address" && choice?.onDevice && preview) {
      const local = loopbackLink(navigation.address);
      if (local) return preview(local);
    }
    return host.client.browserTabNavigate({ runnerId, tabId, navigation });
  };
  const newPage = useNewTabPage(tab, navigate, choice);
  const blocked = connection !== "connected" ? "Reconnecting to server…" : unavailable;
  const reload = () => (tab.live ? navigate({ kind: "reload" }) : runtime.requests.start(tabId));
  const replacement = tab.prompts.some((p) => p.kind === "certificate")
    ? pageReplacement(host.client, { ...tab, surface: "panel" }, engine, reload)
    : newPage;
  const showing = isShown && tab.live && !blocked && !tab.error && !replacement;
  const view = useLiveCanvas(tab, showing, runner);
  const status = livePageStatus(
    tab,
    engine,
    blocked,
    view.issue,
    !view.accepts && !replacement,
    runner?.displayName ?? "Runner",
  );
  const restart = () => {
    if (status?.retry === "view") view.retry();
    else void reload().catch(reportBrowserFailure("Could not start the page"));
  };
  return { blocked, showing, navigate, replacement, status, restart, view };
}

function useOpenExternalPage(
  tab: BrowserTabSummary,
  source: ReturnType<typeof useBrowserLinkSource>,
) {
  const { openExternalUrl } = useShellPlatform();

  if (!/^https?:/.test(tab.url)) return;
  const link = systemLink(tab.url, source);
  if (link.blockedReason) return;
  return () => {
    void link
      .open(openExternalUrl)
      .catch(reportBrowserFailure("Could not open the system browser"));
  };
}

function useLiveCanvas(
  tab: BrowserTabSummary,
  showing: boolean,
  runner: RunnerSummary | undefined,
) {
  const host = useHostConnection();
  const runtime = useBrowserRuntime();
  const [channel] = useState(viewChannel);
  const { tabId } = tab;
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [addressFocus, focusAddress] = useState(0);
  const keyboard = useRef<HTMLTextAreaElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const { accepts, issue, retry, setBounds, setViewport } = useBrowserView({
    host,
    tab,
    visible: showing,
    instanceId: runner?.instanceId,
    takeFitClaim: () => runtime.claimFit.delete(tabId),
    onConnection: channel.set,
    onPicture(message, bytes, frame) {
      void createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }))
        .then((bitmap) => {
          try {
            const image = canvas.current;
            if (frame.signal.aborted || !image) return;
            if (image.width !== bitmap.width) image.width = bitmap.width;
            if (image.height !== bitmap.height) image.height = bitmap.height;
            const context = image.getContext("bitmaprenderer", { alpha: false });
            if (!context) throw new Error("Missing canvas context.");
            context.transferFromImageBitmap(bitmap);
            setSize((current) =>
              sameBrowserPageSize(current, message)
                ? current
                : { width: message.width, height: message.height },
            );
            frame.shown();
          } finally {
            bitmap.close();
          }
        })
        .catch(() => frame.fail(new Error("Could not display this picture.")));
    },
    onMessage(message, send) {
      switch (message.type) {
        case "page_state":
          if (canvas.current) canvas.current.style.cursor = message.cursor;
          break;
        case "tap_result":
          break;
        case "copied":
          if (message.text) void writeClipboard(message, send);
          break;
        case "reveal":
          area.current?.scrollTo({ left: message.box.x, top: message.box.y });
          break;
        case "protocol_error":
          toast.error(message.failure.message);
          break;
        default:
          channel.receive(message);
      }
    },
  });
  useEffect(() => {
    const image = canvas.current;
    const field = keyboard.current;
    const panel = area.current;
    if (!showing || !image || !field || !panel) return;
    const measure = () => setBounds({ width: panel.clientWidth, height: panel.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    const unbind = bindPageInput(image, field, channel.send, runner?.platform === "darwin", () =>
      focusAddress((n) => n + 1),
    );
    const unregister = runtime.focus.registerPage(tabId, () =>
      field.focus({ preventScroll: true }),
    );
    return () => {
      observer.disconnect();
      unregister();
      unbind();
    };
  }, [tabId, showing, runner?.platform, runtime, channel, setBounds]);

  return {
    channel,
    accepts,
    size,
    keyboard,
    area,
    canvas,
    addressFocus,
    issue,
    retry,
    setViewport,
  };
}

async function writeClipboard(
  message: Extract<BrowserViewServerMessage, { type: "copied" }>,
  send: (message: BrowserViewInput) => void,
) {
  let written = false;
  try {
    await navigator.clipboard.writeText(message.text);
    written = true;
  } catch (cause) {
    reportBrowserFailure("Could not copy text")(cause);
  }
  if (message.cut) send({ type: "cut_result", requestId: message.requestId, written });
}
