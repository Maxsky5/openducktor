import {
  LOCAL_IMAGE_MAX_BYTES,
  type LocalImageReadInput,
  type LocalImageReadResult,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  type HostOperationErrorAggregate,
  type HostPathAccessErrorAggregate,
  type HostPathNotFoundErrorAggregate,
  HostValidationError,
  type HostValidationErrorAggregate,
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

const invalidImage = (path: string, message: string) =>
  new HostValidationError({ message, details: { field: "path", path } });

/**
 * Reads an image file of the host, such as an agent screenshot that a chat reply shows. Any
 * absolute path works. Only PNG, JPEG, GIF, and WebP content up to the size limit loads.
 */
export const readLocalImage = (
  port: Pick<LocalAttachmentPort, "isAbsolutePath" | "fileInfo" | "readFile">,
  { path }: LocalImageReadInput,
): Effect.Effect<
  LocalImageReadResult,
  | HostValidationErrorAggregate
  | HostOperationErrorAggregate
  | HostPathAccessErrorAggregate
  | HostPathNotFoundErrorAggregate
> =>
  Effect.gen(function* () {
    if (!port.isAbsolutePath(path)) {
      return yield* invalidImage(path, `Use an absolute path to show the image ${path}.`);
    }
    const unsupported = () => invalidImage(path, `${path} is not a PNG, JPEG, GIF, or WebP image.`);
    if (!IMAGE_FILE.test(path)) return yield* unsupported();
    const info = yield* port.fileInfo(path);
    if (!info.isFile) {
      return yield* invalidImage(path, `${path} is not a file.`);
    }
    const tooLarge = () =>
      invalidImage(
        path,
        `${path} is larger than ${LOCAL_IMAGE_MAX_BYTES / (1024 * 1024)} MB, so the app does not show it.`,
      );
    if (info.byteSize > LOCAL_IMAGE_MAX_BYTES) return yield* tooLarge();
    const bytes = yield* port.readFile(path);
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
