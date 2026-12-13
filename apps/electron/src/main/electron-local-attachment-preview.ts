import {
  LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE,
  localAttachmentUnavailableDetailsSchema,
} from "@openducktor/contracts";
import type { EffectNodeHostCommandRouter } from "@openducktor/host";
import { pathToFileURL } from "node:url";
import { Cause, Effect, Exit, Option } from "effect";
import { z } from "zod";
import type { ElectronLocalAttachmentPreviewResult } from "../shared/electron-bridge-contract";
import {
  ElectronOperationError,
  type ElectronOperationErrorAggregate,
  ElectronValidationError,
  type ElectronValidationErrorAggregate,
  errorMessage,
  isElectronError,
} from "../effect/electron-errors";

export const ELECTRON_LOCAL_ATTACHMENT_PREVIEW_PROTOCOL = "openducktor-local-attachment";

const ELECTRON_LOCAL_ATTACHMENT_PREVIEW_HOST = "preview";
const localAttachmentPreviewPathSchema = z.string().refine((path) => path.trim().length > 0);
const resolvedLocalAttachmentSchema = z.object({ path: z.string() });
const hostValidationErrorSchema = z.object({
  _tag: z.literal("HostValidationError"),
  field: z.string().optional(),
  message: z.string(),
});
const unavailableHostAttachmentErrorSchema = z.object({
  _tag: z.literal("HostValidationError"),
  details: localAttachmentUnavailableDetailsSchema,
});

type ElectronPreviewProtocol = {
  handle(scheme: string, handler: (request: Request) => Response | Promise<Response>): void;
};

type ElectronPreviewSession = {
  protocol: ElectronPreviewProtocol;
};

type ElectronPreviewNet = {
  fetch(url: string): Promise<Response>;
};

type RegisterElectronLocalAttachmentPreviewProtocolInput = {
  net: ElectronPreviewNet;
  resolveLocalAttachmentPath: (filePath: string) => Promise<string>;
  session: ElectronPreviewSession;
};

export const readLocalAttachmentPreviewPath = (filePath: string): string => {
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

const readLocalAttachmentPreviewPathEffect = (
  filePath: string,
): Effect.Effect<string, ElectronValidationErrorAggregate> =>
  Effect.try({
    try: () => readLocalAttachmentPreviewPath(filePath),
    catch: (cause) =>
      cause instanceof ElectronValidationError
        ? cause
        : new ElectronValidationError({
            operation: "electron.preview.read-path",
            message: errorMessage(cause),
            field: "path",
            cause,
          }),
  });

export const createElectronLocalAttachmentPreviewUrl = (filePath: string): string => {
  const previewPath = readLocalAttachmentPreviewPath(filePath);
  return `${ELECTRON_LOCAL_ATTACHMENT_PREVIEW_PROTOCOL}://${ELECTRON_LOCAL_ATTACHMENT_PREVIEW_HOST}/${encodeURIComponent(previewPath)}`;
};

export const resolveElectronLocalAttachmentPreview = async (
  resolveLocalAttachmentPath: (filePath: string) => Promise<string>,
  filePath: string,
  reportFailure: (cause: unknown) => void,
): Promise<ElectronLocalAttachmentPreviewResult> => {
  let requestedPath: string;
  try {
    requestedPath = readLocalAttachmentPreviewPath(filePath);
  } catch (cause) {
    if (
      !(
        cause instanceof ElectronValidationError && cause.operation === "electron.preview.read-path"
      )
    ) {
      reportFailure(cause);
    }
    return { ok: false, message: errorMessage(cause) };
  }

  try {
    const resolvedPath = await resolveLocalAttachmentPath(requestedPath);
    return { ok: true, src: createElectronLocalAttachmentPreviewUrl(resolvedPath) };
  } catch (cause) {
    if (
      cause instanceof ElectronValidationError &&
      cause.operation === "electron.preview.resolve-staged-path" &&
      unavailableHostAttachmentErrorSchema.safeParse(cause.cause).success
    ) {
      return {
        ok: false,
        message: LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE,
      };
    }
    if (
      !(
        cause instanceof ElectronValidationError &&
        cause.operation === "electron.preview.resolve-staged-path"
      )
    ) {
      reportFailure(cause);
    }
    return { ok: false, message: errorMessage(cause) };
  }
};

export const readElectronLocalAttachmentPreviewRequestPath = (requestUrl: string): string => {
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

const readElectronLocalAttachmentPreviewRequestPathEffect = (
  requestUrl: string,
): Effect.Effect<string, ElectronValidationErrorAggregate> =>
  Effect.try({
    try: () => readElectronLocalAttachmentPreviewRequestPath(requestUrl),
    catch: (cause) =>
      cause instanceof ElectronValidationError
        ? cause
        : new ElectronValidationError({
            operation: "electron.preview.read-request-path",
            message: errorMessage(cause),
            field: "url",
            cause,
            details: { requestUrl },
          }),
  });

const createLocalAttachmentPreviewErrorResponse = (cause: unknown, status: 400 | 500): Response =>
  new Response(errorMessage(cause) || "Local attachment preview failed.", {
    status,
  });

const resolveLocalAttachmentPathEffect = (
  resolveLocalAttachmentPath: (filePath: string) => Promise<string>,
  requestedPath: string,
): Effect.Effect<string, ElectronOperationErrorAggregate | ElectronValidationErrorAggregate> =>
  Effect.tryPromise({
    try: () => resolveLocalAttachmentPath(requestedPath),
    catch: (cause) =>
      cause instanceof ElectronValidationError || cause instanceof ElectronOperationError
        ? cause
        : new ElectronOperationError({
            operation: "electron.preview.resolve-path",
            message: errorMessage(cause),
            path: requestedPath,
            cause,
          }),
  }).pipe(
    Effect.flatMap((resolvedPath) =>
      readLocalAttachmentPreviewPathEffect(resolvedPath).pipe(
        Effect.mapError(
          (cause) =>
            new ElectronValidationError({
              operation: "electron.preview.validate-resolved-path",
              message: cause.message,
              field: "path",
              cause,
              details: { requestedPath },
            }),
        ),
      ),
    ),
  );

const fetchLocalAttachmentPreviewEffect = (
  net: ElectronPreviewNet,
  resolvedPath: string,
): Effect.Effect<Response, ElectronOperationError> =>
  Effect.tryPromise({
    try: () => net.fetch(pathToFileURL(resolvedPath).href),
    catch: (cause) =>
      new ElectronOperationError({
        operation: "electron.preview.fetch-file",
        message: errorMessage(cause),
        path: resolvedPath,
        cause,
      }),
  });

export const registerElectronLocalAttachmentPreviewProtocol = ({
  net,
  resolveLocalAttachmentPath,
  session,
}: RegisterElectronLocalAttachmentPreviewProtocolInput): void => {
  session.protocol.handle(ELECTRON_LOCAL_ATTACHMENT_PREVIEW_PROTOCOL, async (request) => {
    const effect = Effect.gen(function* () {
      const requestedPath = yield* readElectronLocalAttachmentPreviewRequestPathEffect(request.url);
      const resolvedPath = yield* resolveLocalAttachmentPathEffect(
        resolveLocalAttachmentPath,
        requestedPath,
      );
      return yield* fetchLocalAttachmentPreviewEffect(net, resolvedPath);
    });

    const exit = await Effect.runPromiseExit(effect);
    if (Exit.isSuccess(exit)) {
      return exit.value;
    }

    const firstFailure = Cause.findErrorOption(exit.cause);
    if (Option.isSome(firstFailure) && firstFailure.value instanceof ElectronValidationError) {
      return createLocalAttachmentPreviewErrorResponse(firstFailure.value, 400);
    }
    if (Option.isSome(firstFailure)) {
      return createLocalAttachmentPreviewErrorResponse(firstFailure.value, 500);
    }
    return createLocalAttachmentPreviewErrorResponse(
      new ElectronOperationError({
        operation: "electron.preview.handle-request",
        message: "Local attachment preview failed.",
        details: { defect: true },
      }),
      500,
    );
  });
};

/** Resolves a staged attachment path through the embedded runner of the host. */
export const resolveHostLocalAttachmentPreviewPathEffect = (
  hostCommandRouter: Pick<EffectNodeHostCommandRouter, "embeddedRunnerId" | "invoke">,
  filePath: string,
) =>
  Effect.gen(function* () {
    const resolved = yield* hostCommandRouter
      .invoke("workspace_resolve_local_attachment_path", {
        runnerId: hostCommandRouter.embeddedRunnerId,
        path: filePath,
      })
      .pipe(
        Effect.mapError((cause) => {
          if (isElectronError(cause)) {
            return cause;
          }
          const validation = hostValidationErrorSchema.safeParse(cause);
          if (validation.success) {
            return new ElectronValidationError({
              operation: "electron.preview.resolve-staged-path",
              message: validation.data.message,
              field: validation.data.field ?? "path",
              cause,
              details: { filePath },
            });
          }
          return new ElectronOperationError({
            operation: "electron.preview.resolve-host-path",
            message: errorMessage(cause),
            path: filePath,
            cause,
          });
        }),
      );
    const parsedResolved = resolvedLocalAttachmentSchema.safeParse(resolved);
    if (!parsedResolved.success) {
      return yield* Effect.fail(
        new ElectronValidationError({
          operation: "electron.preview.resolve-host-path",
          message: "Local attachment preview resolver returned an invalid response.",
          field: "path",
          details: { filePath },
        }),
      );
    }

    return yield* readLocalAttachmentPreviewPathEffect(parsedResolved.data.path).pipe(
      Effect.mapError(
        (cause) =>
          new ElectronValidationError({
            operation: "electron.preview.validate-host-path",
            message: cause.message,
            field: "path",
            cause,
            details: { filePath },
          }),
      ),
    );
  });
