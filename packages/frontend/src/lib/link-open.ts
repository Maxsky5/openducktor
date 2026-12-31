import {
  loopbackLink,
  type BrowserLinkSource,
} from "@openducktor/frontend-core/browser/browser-links";
import { isBrowserNavigableUrl } from "@openducktor/contracts";
import { createListeners } from "@openducktor/frontend-core/lib/listeners";
import type { ExternalUrlOpener } from "./open-external-url";
import { readDevicePlatform } from "./device-platform";
import { hasPlatformModifier, platformKeyLabels } from "./keyboard-shortcuts";

/** Where a link opens: the default browser of the system, or a browser tab of OpenDucktor. */
export type LinkOpenChoice = "system" | "app";

/** The browser tabs of the page that shows, which can open a link in a new tab. */
export type InAppLinkTarget = {
  source?: BrowserLinkSource | undefined;
  /** Why no tab can open now, such as the tab limit, or null when one can. */
  blockedReason: string | null;
  open(url: string): Promise<void>;
};

/** The element or point that a menu shows next to, in viewport pixels. */
export type ViewportBox = { x: number; y: number; width: number; height: number };

type LinkSource = BrowserLinkSource & { processPort?: true };

export type LinkMenuRequest = {
  source?: LinkSource | undefined;
  url: string;
  anchor: ViewportBox;
};

export type LinkClick = Pick<MouseEvent, "metaKey" | "ctrlKey" | "shiftKey" | "altKey">;

/** The key cap label of the modifier that a click needs: ⌘ on macOS, Ctrl elsewhere. */
export const linkModifierLabel = (): string => platformKeyLabels(readDevicePlatform()).modifier;

/** Mod+Click opens the system browser, and Shift+Mod+Click a browser tab. Other clicks ask. */
export const linkOpenChoiceForClick = (click: LinkClick): LinkOpenChoice | null => {
  if (!hasPlatformModifier(click, readDevicePlatform()) || click.altKey) return null;
  return click.shiftKey ? "app" : "system";
};

const targets: InAppLinkTarget[] = [];
let menu: LinkMenuRequest | null = null;
const listeners = createListeners();

export const subscribeLinkOpen = listeners.subscribe;

/** The browser tabs that open links now: the page that registered last. */
export const inAppLinkTarget = (): InAppLinkTarget | null => targets[targets.length - 1] ?? null;

/** Lets the page that shows open links in its browser tabs, until the returned call. */
export const registerInAppLinkTarget = (target: InAppLinkTarget): (() => void) => {
  targets.push(target);
  listeners.notify();
  return () => {
    const index = targets.lastIndexOf(target);
    if (index >= 0) targets.splice(index, 1);
    listeners.notify();
  };
};

export const linkMenuRequest = (): LinkMenuRequest | null => menu;

export const closeLinkMenu = (): void => {
  if (menu === null) return;
  menu = null;
  listeners.notify();
};

export function systemLink(url: string, source?: LinkSource) {
  const local = loopbackLink(url);
  let blockedReason: string | null = null;
  if (local) blockedReason = source ? source.systemReason : "Select the runner of this link first.";
  else if (source?.processPort)
    blockedReason =
      "Only loopback ports can be forwarded. Open this port in the OpenDucktor browser.";
  return {
    blockedReason,
    async open(openExternalUrl: ExternalUrlOpener) {
      if (blockedReason) throw new Error(blockedReason);
      if (local && source) return source.openSystem(local, openExternalUrl);
      return openExternalUrl(url);
    },
  };
}

export const inAppLinkBlockedReason = (
  url: string,
  target: InAppLinkTarget | null,
  source?: LinkSource,
): string | null => {
  if (!isBrowserNavigableUrl(url)) return "This link is not a web page.";
  if (!target) return "Open a task or session page to open links in a browser tab.";
  if (
    (source?.processPort || loopbackLink(url)) &&
    (!source ||
      source.runnerId !== target.source?.runnerId ||
      source.workspaceId !== target.source.workspaceId)
  )
    return "Open a task or session on this runner in the same workspace.";
  if (source?.preview && loopbackLink(url)) return null;
  return target.blockedReason;
};

export const openLink = async (
  url: string,
  choice: LinkOpenChoice,
  openExternalUrl: ExternalUrlOpener,
  source?: LinkSource,
): Promise<void> => {
  closeLinkMenu();
  if (choice === "system") return systemLink(url, source).open(openExternalUrl);
  const target = inAppLinkTarget();
  const reason = inAppLinkBlockedReason(url, target, source);
  if (!target || reason)
    throw new Error(reason ?? "Open a task or session page to open links in a browser tab.");
  const loopback = loopbackLink(url);
  if (loopback && source?.preview) return source.preview(loopback);
  await target.open(loopback ?? url);
};

/** Shows the link menu, such as for a right-click. The menu says why a choice cannot run. */
export const showLinkMenu = (url: string, anchor: ViewportBox, source?: LinkSource): void => {
  menu = { url, anchor, ...(source && (source.processPort || loopbackLink(url)) && { source }) };
  listeners.notify();
};

/** A shortcut uses the same content runner and availability checks as the menu. */
export const openClickedLink = async (
  url: string,
  click: LinkClick,
  anchor: ViewportBox,
  openExternalUrl: ExternalUrlOpener,
  source?: LinkSource,
): Promise<void> => {
  const choice = linkOpenChoiceForClick(click);
  const target = inAppLinkTarget();
  if (source?.processPort || loopbackLink(url)) {
    if (!source) throw new Error("Select the runner of this link first.");
    if (
      !choice ||
      (choice === "system"
        ? systemLink(url, source).blockedReason
        : inAppLinkBlockedReason(url, target, source))
    ) {
      showLinkMenu(url, anchor, source);
      return;
    }
  }
  if (choice || !target || !isBrowserNavigableUrl(url)) {
    await openLink(url, choice ?? "system", openExternalUrl, source);
    return;
  }
  showLinkMenu(url, anchor, source);
};
