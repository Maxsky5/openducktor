import {
  LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE,
  LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE,
  runnerIdSchema,
} from "@openducktor/contracts";
import { hostErrorResponse, type EffectNodeHostCommandRouter } from "@openducktor/host";
import { Effect } from "effect";
import { lookup as lookupMimeType } from "mime-types";
import { WebHostRequestError } from "./effect/web-errors";

export const localAttachmentPreviewResponse = (
  request: Request,
  preview: EffectNodeHostCommandRouter["previewAttachment"],
  corsHeaders: HeadersInit,
): Effect.Effect<Response, WebHostRequestError> =>
  Effect.gen(function* () {
    const { searchParams } = new URL(request.url);
    const id = runnerIdSchema.safeParse(searchParams.get("runnerId"));
    const path = searchParams.get("path");
    if (!id.success || !path?.trim())
      return yield* new WebHostRequestError({
        status: 400,
        message: "A preview needs the runner ID and staged file path.",
      });
    const { bytes, name } = yield* preview(id.data, path).pipe(
      Effect.mapError((error) => {
        const response = hostErrorResponse(error);
        const message = response.message ?? "The runner could not read this staged attachment.";
        const status =
          message === LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE
            ? 404
            : message === LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE
              ? 403
              : 503;
        return new WebHostRequestError({ message, status });
      }),
    );
    const headers = new Headers(corsHeaders);
    headers.set("cache-control", "no-store, private");
    headers.set("content-type", lookupMimeType(name) || "application/octet-stream");
    headers.set("x-content-type-options", "nosniff");
    headers.set("content-security-policy", "sandbox");
    return new Response(bytes, { headers });
  });
