import { z } from "zod";

// Base64 and the command envelope must fit in the 32 MiB remote reply.
export const MAX_MEDIA_PREVIEW_BYTES = 20 * 1024 * 1024;

const mimeByExtension = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".weba": "audio/webm",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".ogv": "video/ogg",
  ".mov": "video/quicktime",
} as const;

export const mediaPreviewMimeSchema = z.enum(mimeByExtension);
const mediaTypes = new Map(Object.entries(mimeByExtension));
export const mediaPreviewMime = (extension: string) => mediaTypes.get(extension.toLowerCase());
