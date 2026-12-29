/** Opens an http or https URL in a new browser tab. The new page cannot reach this one. */
export const openExternalBrowserUrl = async (url: string): Promise<void> => {
  if (!URL.canParse(url)) throw new Error("Use an absolute http or https external URL.");
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol))
    throw new Error("Use an http or https external URL.");
  window.open(parsed.href, "_blank", "noopener,noreferrer");
};
