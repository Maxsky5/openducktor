// The browser or the Save dialog reads the Blob after the click, so the URL stays valid a while.
const BLOB_URL_LIFETIME_MS = 60_000;

/** Gives a Blob to the browser download, or to the Save dialog of the desktop app, under a name. */
export const saveBlob = (blob: Blob, fileName: string): void => {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = "noopener";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), BLOB_URL_LIFETIME_MS);
};
