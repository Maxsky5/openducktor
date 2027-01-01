import { parseBrowserAddress } from "@openducktor/contracts";
import { loopbackLink } from "@openducktor/frontend-core/browser/browser-links";

export function deviceAddress(address: string) {
  const result = parseBrowserAddress(address);
  if (!result.ok) return null;
  const url = new URL(result.url);
  if (url.username || url.password) return null;
  return loopbackLink(result.url) ?? result.url;
}

export function deviceDevPage(url: string) {
  const local = loopbackLink(url);
  if (!local) return null;
  const { username, password } = new URL(local);
  return username || password ? null : local;
}

export function deviceDevPages(tabs: readonly { url: string }[], ports: string[]) {
  const pages = new Set<string>();
  for (const address of [...tabs.map((tab) => tab.url), ...ports]) {
    const url = deviceDevPage(address);
    if (url) pages.add(url);
  }
  return [...pages];
}
