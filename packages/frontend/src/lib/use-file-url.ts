import { useLayoutEffect, useState } from "react";

const openUrls = new WeakMap<File, { src: string; users: number }>();

const openFileUrl = (file: File): string => {
  const url = openUrls.get(file) ?? { src: URL.createObjectURL(file), users: 0 };
  url.users += 1;
  openUrls.set(file, url);
  return url.src;
};

/** Waits for the task to end, so an element that takes the place of another one keeps the URL. */
const closeFileUrl = (file: File): void => {
  setTimeout(() => {
    const url = openUrls.get(file);
    if (!url) return;
    url.users -= 1;
    if (url.users > 0) return;
    openUrls.delete(file);
    URL.revokeObjectURL(url.src);
  });
};

/**
 * The URL of a file of this device, or null without a file. All views of one file share the URL, so
 * the browser decodes a picture once and a new element shows it in its first frame.
 */
export const useFileUrl = (file: File | null): string | null => {
  const [opened, setOpened] = useState<{ file: File; src: string } | null>(null);
  // Before paint, so no frame shows the place of the picture without the picture.
  useLayoutEffect(() => {
    if (!file) return;
    setOpened({ file, src: openFileUrl(file) });
    return () => closeFileUrl(file);
  }, [file]);
  return file !== null && opened?.file === file ? opened.src : null;
};
