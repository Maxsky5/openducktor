import { type CanonicalPathPlatform, normalizePathForComparison } from "@openducktor/path-support";

export {
  type CanonicalPathPlatform,
  canonicalPathsEqual,
  normalizePathForComparison,
} from "@openducktor/path-support";

/**
 * Builds a platform-aware directory key. On Windows it normalizes separators and drive/path case;
 * on POSIX it trims only trailing slashes so literal backslashes stay distinct directory names.
 */
export const directoryComparisonKey = (
  value: string,
  platform: CanonicalPathPlatform = process.platform === "win32" ? "windows" : "posix",
): string => {
  if (platform === "windows") {
    return normalizePathForComparison(value);
  }
  const trimmed = value.replace(/\/+$/g, "");
  return trimmed.length > 0 ? trimmed : value;
};
