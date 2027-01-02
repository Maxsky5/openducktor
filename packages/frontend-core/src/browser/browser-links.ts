import { loopbackTarget, type RunnerSummary, type PortForwardBridge } from "@openducktor/contracts";
import { browserUnavailable } from "./browser-view";
import type { HostConnection } from "../connection/host-connection";

export function loopbackLink(href: string) {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(url.protocol) || !loopbackTarget(url.hostname)) return null;
  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
  if (url.hostname === "[::]") url.hostname = "[::1]";
  return url.href;
}

export type BrowserLinkSource = {
  runnerId: string;
  workspaceId: string;
  systemReason: string | null;
  forward: boolean;
  /** Renders a loopback page of the runner on this computer, in the tab with this ID. */
  preview?: ((tabId: string, url: string) => Promise<void>) | undefined;
  openSystem(url: string, open: (href: string) => Promise<void>): Promise<void>;
};

export function browserLinkSource(
  host: HostConnection,
  runner: RunnerSummary,
  workspaceId: string,
  own: boolean,
  forwards: PortForwardBridge | undefined,
  serverId: string,
  notice: (message: string) => void,
): BrowserLinkSource {
  const systemReason = own
    ? null
    : (browserUnavailable(host, runner) ??
      (forwards ? null : "Use the desktop app or a local web runner to forward this port."));
  const input = (url: string) => ({
    serverId,
    workspaceId,
    runnerId: runner.runnerId,
    runnerName: runner.displayName,
    url,
  });
  const preview = !own && !systemReason && forwards?.preview;
  return {
    preview: preview ? (tabId, url) => preview(tabId, input(url)) : undefined,
    runnerId: runner.runnerId,
    workspaceId,
    systemReason,
    forward: !own && !!forwards,
    async openSystem(url, open) {
      if (systemReason) throw new Error(systemReason);
      if (own) return open(url);
      if (!forwards) throw new Error("Open this port in a live tab.");
      const result = await forwards.open(input(url));
      if (!result.nameResolves)
        notice(
          "Safari cannot resolve this address on this computer. Use Chrome, Firefox or the OpenDucktor browser.",
        );
      await open(result.url);
    },
  };
}
