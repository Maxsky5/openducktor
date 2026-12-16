import { extractSavedBrowserScreenshotUrls } from "@openducktor/core";
import { isAbsolutePath, resolveAgainstWorkingDirectory } from "@openducktor/path-support";

const WINDOWS_DRIVE_PATH = /^[a-z]:[\\/]/i;
const URL_SCHEME = /^[a-z][a-z\d+.-]*:\/\//i;
const LOCAL_IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp)$/i;

/**
 * The host path of an image source that names a local file: a `file:` URL, an absolute POSIX path,
 * or a Windows drive path. Other sources, such as web URLs, return null.
 */
export const localImagePathOf = (source: string): string | null => {
  const trimmed = source.trim();
  if (trimmed.length === 0 || /[\r\n]/.test(trimmed)) return null;
  if (/^file:/i.test(trimmed)) {
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(trimmed).pathname);
    } catch {
      return null;
    }
    return /^\/[a-z]:\//i.test(pathname) ? pathname.slice(1) : pathname;
  }
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  return WINDOWS_DRIVE_PATH.test(trimmed) ? trimmed : null;
};

/** True when a local host file path uses an image extension that `local_image_read` supports. */
export const isLocalReadableImagePath = (filePath: string): boolean => {
  const trimmed = filePath.trim();
  if (trimmed.length === 0 || trimmed.length > 4096 || /[\r\n]/.test(trimmed)) return false;
  if (URL_SCHEME.test(trimmed) && !/^file:\/\//i.test(trimmed)) return false;
  return LOCAL_IMAGE_EXTENSION.test(trimmed);
};

/**
 * Resolves a local file path (absolute, `file:` URL, or relative to `workingDirectory`) to an
 * absolute host image path readable by `local_image_read`, or null if it is not a readable image.
 */
export const resolveLocalImageFilePath = (
  rawPath: string,
  workingDirectory?: string | null,
): string | null => {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0 || /[\r\n]/.test(trimmed)) return null;
  if (URL_SCHEME.test(trimmed) && !/^file:\/\//i.test(trimmed)) return null;

  const direct = localImagePathOf(trimmed);
  if (direct !== null) {
    return isLocalReadableImagePath(direct) ? direct : null;
  }

  const trimmedDir = workingDirectory?.trim() ?? "";
  if (trimmedDir.length === 0 || !isAbsolutePath(trimmedDir)) return null;
  const resolved = resolveAgainstWorkingDirectory(trimmedDir, trimmed);
  return isAbsolutePath(resolved) && isLocalReadableImagePath(resolved) ? resolved : null;
};

/**
 * The saved screenshot files of a browser tool result (`odt_browser_*`). Every runtime keeps the
 * `Saved to file:///….png.` marker in its output text.
 */
export const browserToolScreenshotPaths = (output: string | undefined): string[] => {
  const urls = extractSavedBrowserScreenshotUrls(output);
  if (urls.length === 0) return [];
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const url of urls) {
    const resolved = localImagePathOf(url);
    if (resolved !== null && !seen.has(resolved)) {
      seen.add(resolved);
      paths.push(resolved);
    }
  }
  return paths;
};
