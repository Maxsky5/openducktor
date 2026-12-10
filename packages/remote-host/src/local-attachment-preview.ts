import { createReadStream, type Stats } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE,
  LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE,
} from "@openducktor/contracts";
import { z } from "zod";
import type { createLocalAttachmentAdapter } from "@openducktor/host";
import { Effect } from "effect";
import { lookup as lookupMimeType } from "mime-types";
import { errorMessage, WebHostRequestError } from "./effect/web-errors";
import { nodeReadableStream } from "./node-readable-stream";
const missingPathError = z.object({ code: z.enum(["ENOENT", "ENOTDIR"]) });
const rejectWebHostRequest = (message: string, status: number) =>
  Effect.fail(new WebHostRequestError({ message, status }));
const isWithinDirectory = (directory: string, candidate: string): boolean => {
  const relative = path.relative(directory, candidate);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
};

const statLocalAttachmentPreview = (
  requestedPath: string,
): Effect.Effect<Stats, WebHostRequestError> =>
  Effect.tryPromise({
    try: () => stat(requestedPath),
    catch: (error) => {
      const missing = missingPathError.safeParse(error).success;
      return new WebHostRequestError({
        message: missing
          ? LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE
          : `Failed to stat local attachment preview: ${errorMessage(error)}`,
        status: missing ? 404 : 500,
      });
    },
  });

export const localAttachmentPreviewResponse = (
  request: Request,
  localAttachmentPort: ReturnType<typeof createLocalAttachmentAdapter>,
  corsHeaders: HeadersInit,
): Effect.Effect<Response, WebHostRequestError> =>
  Effect.gen(function* () {
    const requestUrl = new URL(request.url);
    const requestedPath = requestUrl.searchParams.get("path");
    if (!requestedPath) {
      return yield* rejectWebHostRequest("Local attachment preview path is required.", 400);
    }

    if (!path.isAbsolute(requestedPath))
      return yield* rejectWebHostRequest("Local attachment preview needs an absolute path.", 400);
    const resolve = (file: string) =>
      Effect.tryPromise({
        try: () => realpath(file),
        catch: (error) => {
          const missing = missingPathError.safeParse(error).success;
          return new WebHostRequestError({
            message: missing
              ? LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE
              : `Failed to resolve local attachment preview path: ${errorMessage(error)}`,
            status: missing ? 404 : 500,
          });
        },
      });
    const canonicalPath = yield* resolve(requestedPath);
    let authorized = false;
    for (const root of [
      localAttachmentPort.stageDirectory(),
      localAttachmentPort.queueDirectory?.(),
    ]) {
      if (!root) continue;
      const canonicalDirectory = yield* resolve(root).pipe(
        Effect.catchIf(
          (error) => error.status === 404,
          () => Effect.succeed(null),
        ),
      );
      if (canonicalDirectory && isWithinDirectory(canonicalDirectory, canonicalPath)) {
        authorized = true;
        break;
      }
    }
    if (!authorized) {
      return yield* rejectWebHostRequest(LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE, 403);
    }

    const metadata = yield* statLocalAttachmentPreview(canonicalPath);
    if (!metadata.isFile()) {
      return yield* rejectWebHostRequest(
        "Local attachment preview path must reference a file",
        400,
      );
    }

    const file = nodeReadableStream(createReadStream(canonicalPath));
    return new Response(file, {
      headers: {
        ...corsHeaders,
        "cache-control": "no-store, private",
        "content-type": lookupMimeType(canonicalPath) || "application/octet-stream",
      },
    });
  });
