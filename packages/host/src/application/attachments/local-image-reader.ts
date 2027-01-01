import {
  LOCAL_IMAGE_MAX_BYTES,
  type LocalImageReadInput,
  type LocalImageReadResult,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  type HostOperationErrorAggregate,
  type HostPathAccessErrorAggregate,
  HostValidationError,
  type HostValidationErrorAggregate,
  isPathNotFoundError,
} from "../../effect/host-errors";
import type { LocalAttachmentPort } from "../../ports/local-attachment-port";
import { readImageDimensions } from "./image-dimensions";

const IMAGE_FILE = /\.(png|jpe?g|gif|webp)$/i;

/** The format of the content, because a tool can save a JPEG as `shot.png`. */
const mediaTypeOf = (bytes: Uint8Array): LocalImageReadResult["mediaType"] | null => {
  const signature = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(12, bytes.length));
  const text = signature.toString("latin1");
  if (signature.toString("hex", 0, 8) === "89504e470d0a1a0a") return "image/png";
  if (signature.toString("hex", 0, 3) === "ffd8ff") return "image/jpeg";
  if (/^GIF8[79]a/.test(text)) return "image/gif";
  if (text.startsWith("RIFF") && text.endsWith("WEBP")) return "image/webp";
  return null;
};

/** A chat can still refer to an image that the runner can no longer display. */
export class LocalImageUnavailableError extends HostValidationError {}

/**
 * Reads an image file of the host, such as an agent screenshot that a chat reply shows. Any
 * absolute path works. Only PNG, JPEG, GIF, and WebP content up to the size limit loads.
 */
export const readLocalImage = (
  port: Pick<LocalAttachmentPort, "isAbsolutePath" | "fileInfo" | "readFile">,
  { path }: LocalImageReadInput,
): Effect.Effect<
  LocalImageReadResult,
  HostValidationErrorAggregate | HostOperationErrorAggregate | HostPathAccessErrorAggregate
> =>
  Effect.gen(function* () {
    if (!port.isAbsolutePath(path)) {
      return yield* new HostValidationError({
        field: "path",
        message: `Use an absolute path to show the image ${path}.`,
      });
    }
    const unavailable = (message: string) => new LocalImageUnavailableError({ message });
    const missing = () => unavailable(`The image file no longer exists: ${path}`);
    const unsupported = () => unavailable(`${path} is not a PNG, JPEG, GIF, or WebP image.`);
    if (!IMAGE_FILE.test(path)) return yield* unsupported();
    const info = yield* port.fileInfo(path).pipe(Effect.catchTag("HostPathNotFoundError", missing));
    if (!info.isFile) {
      return yield* unavailable(`${path} is not a file.`);
    }
    const tooLarge = () =>
      unavailable(
        `${path} is larger than ${LOCAL_IMAGE_MAX_BYTES / (1024 * 1024)} MB, so the app does not show it.`,
      );
    if (info.byteSize > LOCAL_IMAGE_MAX_BYTES) return yield* tooLarge();
    const bytes = yield* port
      .readFile(path)
      .pipe(Effect.mapError((error) => (isPathNotFoundError(error.cause) ? missing() : error)));
    // The file can grow between the two reads.
    if (bytes.length > LOCAL_IMAGE_MAX_BYTES) return yield* tooLarge();
    const mediaType = mediaTypeOf(bytes);
    if (mediaType === null) return yield* unsupported();
    const dimensions = readImageDimensions(bytes);
    const result: LocalImageReadResult = {
      mediaType,
      bytesBase64: Buffer.from(bytes).toString("base64"),
    };
    if (dimensions !== null) {
      result.width = dimensions.width;
      result.height = dimensions.height;
    }
    return result;
  });
