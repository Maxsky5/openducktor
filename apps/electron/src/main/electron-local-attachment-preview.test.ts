import { describe, expect, test } from "bun:test";
import { HostValidationError } from "../../../../packages/host/src/effect/host-errors";
import { Effect } from "effect";
import { ElectronOperationError, ElectronValidationError } from "../effect/electron-errors";
import {
  createElectronLocalAttachmentPreviewUrl,
  ELECTRON_LOCAL_ATTACHMENT_PREVIEW_PROTOCOL,
  readElectronLocalAttachmentPreviewRequestPath,
  readLocalAttachmentPreviewPath,
  registerElectronLocalAttachmentPreviewProtocol,
  resolveElectronLocalAttachmentPreview,
  resolveHostLocalAttachmentPreviewPath,
} from "./electron-local-attachment-preview";

type PreviewProtocolHandler = (request: Request) => Response | Promise<Response>;
/** The handler that the preview protocol registration received. */
type RegisteredPreviewHandler = { handler: PreviewProtocolHandler | null };
/** A host reply of the wrong shape, as an untyped IPC boundary can deliver it. */
const invalidHostReply: string = JSON.parse("null");

const captureThrown = (action: () => void): Error => {
  try {
    action();
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  throw new Error("Expected action to fail.");
};

const failOnReport = (): never => {
  throw new Error("Expected preview state must not report a failure.");
};

describe("electron local attachment previews", () => {
  test("resolves a staged attachment name with the runner attachments", async () => {
    const requested: string[] = [];
    const path = await resolveHostLocalAttachmentPreviewPath(
      {
        resolve: ({ path }) => {
          requested.push(path);
          return Effect.succeed({ path: "/tmp/openducktor-local-attachments/id-brief.pdf" });
        },
      },
      "brief.pdf",
    );

    expect(path).toBe("/tmp/openducktor-local-attachments/id-brief.pdf");
    expect(requested).toEqual(["brief.pdf"]);
  });

  test("keeps the field and message of a refused staged attachment", async () => {
    const failure = await resolveHostLocalAttachmentPreviewPath(
      {
        resolve: () =>
          Effect.fail(
            new HostValidationError({
              field: "path",
              message: "Attachment path is not a staged local attachment.",
            }),
          ),
      },
      "../outside.png",
    ).catch((cause: unknown) => cause);

    expect(failure).toBeInstanceOf(ElectronValidationError);
    expect(failure).toMatchObject({
      field: "path",
      message: "Attachment path is not a staged local attachment.",
    });
  });

  test("returns a preview URL in a successful IPC result", async () => {
    const result = await resolveElectronLocalAttachmentPreview(
      async (path) => {
        expect(path).toBe("staged.png");
        return "/tmp/openducktor-local-attachments/staged.png";
      },
      " staged.png ",
      failOnReport,
    );

    expect(result).toEqual({
      ok: true,
      src: `${ELECTRON_LOCAL_ATTACHMENT_PREVIEW_PROTOCOL}://preview/%2Ftmp%2Fopenducktor-local-attachments%2Fstaged.png`,
    });
  });

  test("returns a short IPC error when a staged attachment is unavailable", async () => {
    const result = await resolveElectronLocalAttachmentPreview(
      async () => {
        throw new ElectronValidationError({
          operation: "electron.preview.resolve-staged-path",
          message: "Attachment path is not a staged local attachment.",
          field: "path",
          cause: {
            _tag: "HostValidationError",
            field: "path",
            message: "Attachment path is not a staged local attachment.",
            details: { reason: "attachment_unavailable" },
          },
        });
      },
      "old-staged.png",
      failOnReport,
    );

    expect(result).toEqual({
      ok: false,
      message: "This attachment cannot be opened.",
    });
  });

  test("keeps other host path validation messages", async () => {
    const result = await resolveElectronLocalAttachmentPreview(
      async () => {
        throw new ElectronValidationError({
          operation: "electron.preview.resolve-staged-path",
          message: "Attachment path must be a staged attachment filename token.",
          field: "path",
          cause: {
            _tag: "HostValidationError",
            field: "path",
            message: "Attachment path must be a staged attachment filename token.",
          },
        });
      },
      "../brief.pdf",
      failOnReport,
    );

    expect(result).toEqual({
      ok: false,
      message: "Attachment path must be a staged attachment filename token.",
    });
  });

  test("reports an invalid host response without calling the attachment missing", async () => {
    const failure = new ElectronValidationError({
      operation: "electron.preview.resolve-host-path",
      message: "Local attachment preview resolver returned an invalid response.",
      field: "path",
    });
    const reported: unknown[] = [];
    const result = await resolveElectronLocalAttachmentPreview(
      async () => {
        throw failure;
      },
      "staged.png",
      (cause) => reported.push(cause),
    );

    expect(result).toEqual({
      ok: false,
      message: "Local attachment preview resolver returned an invalid response.",
    });
    expect(reported).toEqual([failure]);
  });

  test("keeps unexpected preview failures visible in the IPC result", async () => {
    const failure = new ElectronOperationError({
      operation: "electron.preview.resolve-host-path",
      message: "Attachment storage is not readable.",
    });
    const reported: unknown[] = [];
    const result = await resolveElectronLocalAttachmentPreview(
      async () => {
        throw failure;
      },
      "staged.png",
      (cause) => reported.push(cause),
    );

    expect(result).toEqual({ ok: false, message: "Attachment storage is not readable." });
    expect(reported).toEqual([failure]);
  });

  test("returns a structured IPC error for a blank path without calling the host", async () => {
    const result = await resolveElectronLocalAttachmentPreview(
      async () => {
        throw new Error("A blank path must not reach the host.");
      },
      " ",
      failOnReport,
    );

    expect(result).toEqual({
      ok: false,
      message: "Local attachment preview path must be a non-empty string.",
    });
  });

  test("creates an app protocol URL for staged attachment paths", () => {
    const previewUrl = createElectronLocalAttachmentPreviewUrl(
      "/tmp/openducktor-local-attachments/staged screenshot.png",
    );

    expect(previewUrl).toBe(
      `${ELECTRON_LOCAL_ATTACHMENT_PREVIEW_PROTOCOL}://preview/%2Ftmp%2Fopenducktor-local-attachments%2Fstaged%20screenshot.png`,
    );
    expect(readElectronLocalAttachmentPreviewRequestPath(previewUrl)).toBe(
      "/tmp/openducktor-local-attachments/staged screenshot.png",
    );
  });

  test("rejects missing or malformed preview paths", () => {
    const blankPathError = captureThrown(() => readLocalAttachmentPreviewPath("  "));

    expect(blankPathError).toBeInstanceOf(ElectronValidationError);
    expect(blankPathError).toMatchObject({
      _tag: "ElectronValidationError",
      operation: "electron.preview.read-path",
      message: "Local attachment preview path must be a non-empty string.",
    });
    const invalidUrlError = captureThrown(() =>
      readElectronLocalAttachmentPreviewRequestPath(
        "file:///tmp/openducktor-local-attachments/a.png",
      ),
    );
    expect(invalidUrlError).toBeInstanceOf(ElectronValidationError);
    expect(invalidUrlError).toMatchObject({
      _tag: "ElectronValidationError",
      operation: "electron.preview.validate-url",
      field: "url",
      message: "Invalid local attachment preview URL.",
    });

    const malformedUrlError = captureThrown(() =>
      readElectronLocalAttachmentPreviewRequestPath(
        `${ELECTRON_LOCAL_ATTACHMENT_PREVIEW_PROTOCOL}://preview/%`,
      ),
    );
    expect(malformedUrlError).toBeInstanceOf(ElectronValidationError);
    expect(malformedUrlError).toMatchObject({
      _tag: "ElectronValidationError",
      operation: "electron.preview.decode-url-path",
      field: "url",
      message: "Invalid local attachment preview URL.",
    });
  });

  test("resolves the protocol request through the host before serving the file", async () => {
    const registered: RegisteredPreviewHandler = { handler: null };
    const resolvedPaths: string[] = [];
    const servedUrls: string[] = [];
    const resolvedPath =
      process.platform === "win32"
        ? "C:/tmp/openducktor-local-attachments/resolved.png"
        : "/tmp/openducktor-local-attachments/resolved.png";

    registerElectronLocalAttachmentPreviewProtocol({
      session: {
        protocol: {
          handle(scheme, handler) {
            expect(scheme).toBe(ELECTRON_LOCAL_ATTACHMENT_PREVIEW_PROTOCOL);
            registered.handler = handler;
          },
        },
      },
      net: {
        async fetch(url) {
          servedUrls.push(url);
          return new Response("image bytes", { status: 200 });
        },
      },
      async resolveLocalAttachmentPath(filePath) {
        resolvedPaths.push(filePath);
        return resolvedPath;
      },
    });

    const protocolHandler = registered.handler;
    if (!protocolHandler) {
      throw new Error("Preview protocol handler was not registered.");
    }

    const response = await protocolHandler(
      new Request(
        createElectronLocalAttachmentPreviewUrl("/tmp/openducktor-local-attachments/staged.png"),
      ),
    );

    expect(resolvedPaths).toEqual(["/tmp/openducktor-local-attachments/staged.png"]);
    expect(servedUrls).toEqual([
      process.platform === "win32"
        ? "file:///C:/tmp/openducktor-local-attachments/resolved.png"
        : "file:///tmp/openducktor-local-attachments/resolved.png",
    ]);
    expect(await response.text()).toBe("image bytes");
  });

  test("returns structured error responses for invalid preview requests", async () => {
    const registered: RegisteredPreviewHandler = { handler: null };

    registerElectronLocalAttachmentPreviewProtocol({
      session: {
        protocol: {
          handle(_scheme, handler) {
            registered.handler = handler;
          },
        },
      },
      net: {
        async fetch() {
          throw new Error("Fetch should not run for invalid requests.");
        },
      },
      async resolveLocalAttachmentPath() {
        throw new Error("Resolve should not run for invalid requests.");
      },
    });

    const protocolHandler = registered.handler;
    if (!protocolHandler) {
      throw new Error("Preview protocol handler was not registered.");
    }

    const response = await protocolHandler(new Request("file:///tmp/not-a-preview.png"));

    expect(response.status).toBe(400);
    expect(await response.text()).toBe("Invalid local attachment preview URL.");
  });

  test("returns structured error responses for rejected host resolution", async () => {
    const registered: RegisteredPreviewHandler = { handler: null };

    registerElectronLocalAttachmentPreviewProtocol({
      session: {
        protocol: {
          handle(_scheme, handler) {
            registered.handler = handler;
          },
        },
      },
      net: {
        async fetch() {
          throw new Error("Fetch should not run when resolution fails.");
        },
      },
      async resolveLocalAttachmentPath() {
        throw new ElectronValidationError({
          operation: "electron.preview.resolve-host-path",
          message: "Attachment path is not a staged local attachment.",
          field: "path",
        });
      },
    });

    const protocolHandler = registered.handler;
    if (!protocolHandler) {
      throw new Error("Preview protocol handler was not registered.");
    }

    const response = await protocolHandler(
      new Request(
        createElectronLocalAttachmentPreviewUrl("/tmp/openducktor-local-attachments/outside.png"),
      ),
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toBe("Attachment path is not a staged local attachment.");
  });

  test("returns structured error responses for host resolver operation failures", async () => {
    const registered: RegisteredPreviewHandler = { handler: null };

    registerElectronLocalAttachmentPreviewProtocol({
      session: {
        protocol: {
          handle(_scheme, handler) {
            registered.handler = handler;
          },
        },
      },
      net: {
        async fetch() {
          throw new Error("Fetch should not run when host resolution fails.");
        },
      },
      async resolveLocalAttachmentPath() {
        throw new ElectronOperationError({
          operation: "electron.preview.resolve-host-path",
          message: "Host command router failed.",
        });
      },
    });

    const protocolHandler = registered.handler;
    if (!protocolHandler) {
      throw new Error("Preview protocol handler was not registered.");
    }

    const response = await protocolHandler(
      new Request(
        createElectronLocalAttachmentPreviewUrl("/tmp/openducktor-local-attachments/staged.png"),
      ),
    );

    expect(response.status).toBe(500);
    expect(await response.text()).toBe("Host command router failed.");
  });

  test("returns structured error responses for invalid host resolver return shapes", async () => {
    const registered: RegisteredPreviewHandler = { handler: null };

    registerElectronLocalAttachmentPreviewProtocol({
      session: {
        protocol: {
          handle(_scheme, handler) {
            registered.handler = handler;
          },
        },
      },
      net: {
        async fetch() {
          throw new Error("Fetch should not run when resolution returns an invalid shape.");
        },
      },
      async resolveLocalAttachmentPath() {
        return invalidHostReply;
      },
    });

    const protocolHandler = registered.handler;
    if (!protocolHandler) {
      throw new Error("Preview protocol handler was not registered.");
    }

    const response = await protocolHandler(
      new Request(
        createElectronLocalAttachmentPreviewUrl("/tmp/openducktor-local-attachments/staged.png"),
      ),
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toBe("Local attachment preview path must be a non-empty string.");
  });

  test("returns structured error responses for preview file serving failures", async () => {
    const registered: RegisteredPreviewHandler = { handler: null };

    registerElectronLocalAttachmentPreviewProtocol({
      session: {
        protocol: {
          handle(_scheme, handler) {
            registered.handler = handler;
          },
        },
      },
      net: {
        async fetch() {
          throw new Error("Failed to load preview bytes.");
        },
      },
      async resolveLocalAttachmentPath() {
        return "/tmp/openducktor-local-attachments/resolved.png";
      },
    });

    const protocolHandler = registered.handler;
    if (!protocolHandler) {
      throw new Error("Preview protocol handler was not registered.");
    }

    const response = await protocolHandler(
      new Request(
        createElectronLocalAttachmentPreviewUrl("/tmp/openducktor-local-attachments/staged.png"),
      ),
    );

    expect(response.status).toBe(500);
    expect(await response.text()).toBe("Failed to load preview bytes.");
  });
});
