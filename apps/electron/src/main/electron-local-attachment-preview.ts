import {
  LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE,
  LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE,
  localAttachmentPathInputSchema,
} from "@openducktor/contracts";
import type { EffectNodeHostCommandRouter, HostCommandHandlerError } from "@openducktor/host";
import { localAttachmentPreviewResponse } from "@openducktor/remote-host/local-attachment-preview";
import { ElectronValidationError, errorMessage } from "../effect/electron-errors";
import { Effect } from "effect";
import { z } from "zod";
import type { ElectronLocalAttachmentPreviewResult } from "../shared/electron-bridge-contract";
export const ELECTRON_LOCAL_ATTACHMENT_PREVIEW_PROTOCOL = "openducktor-local-attachment";

const ELECTRON_LOCAL_ATTACHMENT_PREVIEW_HOST = "preview";
const localAttachmentPreviewPathSchema = z.string().refine((path) => path.trim().length > 0);
type ElectronPreviewProtocol = {
  handle(scheme: string, handler: (request: Request) => Response | Promise<Response>): void;
};

type ElectronPreviewSession = {
  protocol: ElectronPreviewProtocol;
};

const readLocalAttachmentPreviewPath = (filePath: string): string => {
  const parsedPath = localAttachmentPreviewPathSchema.safeParse(filePath);
  if (!parsedPath.success) {
    throw new ElectronValidationError({
      operation: "electron.preview.read-path",
      message: "Local attachment preview path must be a non-empty string.",
      field: "path",
      cause: parsedPath.error,
    });
  }

  return parsedPath.data.trim();
};

const createElectronLocalAttachmentPreviewUrl = ({
  runnerId,
  path,
}: {
  runnerId: string;
  path: string;
}): string =>
  `${ELECTRON_LOCAL_ATTACHMENT_PREVIEW_PROTOCOL}://${ELECTRON_LOCAL_ATTACHMENT_PREVIEW_HOST}/${encodeURIComponent(readLocalAttachmentPreviewPath(path))}?runnerId=${encodeURIComponent(runnerId)}`;

export const resolveElectronLocalAttachmentPreview = async (
  resolve: (
    request: z.infer<typeof localAttachmentPathInputSchema>,
  ) => Effect.Effect<{ path: string }, HostCommandHandlerError>,
  request: z.JSONType,
  reportFailure: (cause: unknown) => void,
): Promise<ElectronLocalAttachmentPreviewResult> => {
  const parsed = localAttachmentPathInputSchema.safeParse(request);
  if (!parsed.success || !parsed.data.path.trim())
    return { ok: false, message: "A preview needs the runner ID and staged file path." };
  try {
    const { path } = await Effect.runPromise(
      resolve({ ...parsed.data, path: readLocalAttachmentPreviewPath(parsed.data.path) }),
    );
    return {
      ok: true,
      src: createElectronLocalAttachmentPreviewUrl({ runnerId: parsed.data.runnerId, path }),
    };
  } catch (cause) {
    const message = errorMessage(cause);
    if (
      message === LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE ||
      message === LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE
    )
      return { ok: false, message: LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE };
    reportFailure(cause);
    return { ok: false, message };
  }
};

const readElectronLocalAttachmentPreviewRequestPath = (requestUrl: string): string => {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(requestUrl);
  } catch {
    throw new ElectronValidationError({
      operation: "electron.preview.parse-url",
      message: "Invalid local attachment preview URL.",
      field: "url",
      details: { requestUrl },
    });
  }

  if (
    parsedUrl.protocol !== `${ELECTRON_LOCAL_ATTACHMENT_PREVIEW_PROTOCOL}:` ||
    parsedUrl.hostname !== ELECTRON_LOCAL_ATTACHMENT_PREVIEW_HOST
  ) {
    throw new ElectronValidationError({
      operation: "electron.preview.validate-url",
      message: "Invalid local attachment preview URL.",
      field: "url",
      details: { requestUrl },
    });
  }

  const encodedPath = parsedUrl.pathname.startsWith("/")
    ? parsedUrl.pathname.slice(1)
    : parsedUrl.pathname;
  if (encodedPath.length === 0) {
    throw new ElectronValidationError({
      operation: "electron.preview.validate-url-path",
      message: "Local attachment preview path must be a non-empty string.",
      field: "path",
      details: { requestUrl },
    });
  }

  try {
    return readLocalAttachmentPreviewPath(decodeURIComponent(encodedPath));
  } catch (error) {
    if (error instanceof URIError) {
      throw new ElectronValidationError({
        operation: "electron.preview.decode-url-path",
        message: "Invalid local attachment preview URL.",
        field: "url",
        cause: error,
        details: { requestUrl },
      });
    }
    throw error;
  }
};

export const registerElectronLocalAttachmentPreviewProtocol = ({
  previewAttachment,
  session,
}: {
  previewAttachment: EffectNodeHostCommandRouter["previewAttachment"];
  session: ElectronPreviewSession;
}) => {
  session.protocol.handle(ELECTRON_LOCAL_ATTACHMENT_PREVIEW_PROTOCOL, async (request) => {
    try {
      const path = readElectronLocalAttachmentPreviewRequestPath(request.url);
      const url = new URL(request.url);
      url.searchParams.set("path", path);
      return await Effect.runPromise(
        localAttachmentPreviewResponse(
          new Request(url, { signal: request.signal }),
          previewAttachment,
          {},
        ).pipe(
          Effect.catch((error) =>
            Effect.succeed(new Response(error.message, { status: error.status })),
          ),
        ),
        { signal: request.signal },
      );
    } catch (cause) {
      return new Response(errorMessage(cause), { status: 400 });
    }
  });
};
