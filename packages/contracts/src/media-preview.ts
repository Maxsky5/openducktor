import { z } from "zod";

export const MEDIA_PREVIEW_PATH = "/media-preview/";

/** The URL of one stream of the media stream route under a remote host endpoint. */
export const mediaPreviewUrl = (endpoint: string, streamId: string): string =>
  new URL(endpoint).href.replace(/\/$/, "") + MEDIA_PREVIEW_PATH + streamId;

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
