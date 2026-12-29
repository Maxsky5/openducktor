import { formatBytes } from "../../lib/format-bytes";

export function diffPreviewNotice(bytes: number, hasLines: boolean): string {
  const size = formatBytes(bytes);
  return hasLines
    ? `This diff is ${size}. Only its first part shows.`
    : `This file has a line that is too long to show here (${size}).`;
}

export function unplacedCommentsNotice(partial: boolean): string {
  const reason = partial
    ? "These comments are outside the part that shows."
    : "The lines of these comments changed.";
  return `${reason} They stay pending, and Send includes their saved code context.`;
}
