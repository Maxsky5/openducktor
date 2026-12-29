/** The host and port of a URL or origin, or the text itself when it is not a URL. */
export const browserSiteLabel = (url: string): string => URL.parse(url)?.host || url;

/** An address without its `http://` or `https://` scheme, and without the `/` of an empty path. */
export const browserShortAddress = (address: string): string => {
  const text = address.replace(/^https?:\/\//u, "");
  return text.indexOf("/") === text.length - 1 ? text.slice(0, -1) : text;
};
