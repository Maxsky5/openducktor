import { describe, expect, mock, test } from "bun:test";
import { HostOperationError } from "@openducktor/host";
import {
  LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE,
  LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE,
} from "@openducktor/contracts";
import { Effect } from "effect";
import {
  ELECTRON_LOCAL_ATTACHMENT_PREVIEW_PROTOCOL,
  registerElectronLocalAttachmentPreviewProtocol,
  resolveElectronLocalAttachmentPreview,
} from "./electron-local-attachment-preview";

type PreviewProtocolHandler = (request: Request) => Response | Promise<Response>;
const runnerId = "00000000-0000-4000-8000-000000000001";
const input = { runnerId, path: "staged.png" };
const refuse = (message: string) =>
  Effect.fail(new HostOperationError({ operation: "local-attachment-preview", message }));

function register(
  previewAttachment: Parameters<
    typeof registerElectronLocalAttachmentPreviewProtocol
  >[0]["previewAttachment"],
) {
  let read: PreviewProtocolHandler = () => {
    throw new Error("Missing preview registration.");
  };
  registerElectronLocalAttachmentPreviewProtocol({
    previewAttachment,
    session: {
      protocol: {
        handle(scheme, handler) {
          expect(scheme).toBe(ELECTRON_LOCAL_ATTACHMENT_PREVIEW_PROTOCOL);
          read = handler;
        },
      },
    },
  });
  return (url: string) => read(new Request(url));
}

const failOnReport = (): never => {
  throw new Error("Expected preview state must not report a failure.");
};

describe("electron local attachment previews", () => {
  test("opens the resolved file on the same runner, including spaces and URL delimiters", async () => {
    const path = "/tmp/staged screenshot #2?.png";
    const result = await resolveElectronLocalAttachmentPreview(
      (request) => {
        expect(request).toEqual(input);
        return Effect.succeed({ path });
      },
      { runnerId, path: " staged.png " },
      failOnReport,
    );
    if (!result.ok) throw new Error(result.message);
    const preview = register((id, file) => {
      expect({ runnerId: id, path: file }).toEqual({ runnerId, path });
      return Effect.succeed({ bytes: new Uint8Array([5, 4, 3]), name: "image.png" });
    });
    const response = await preview(result.src);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("content-security-policy")).toBe("sandbox");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([5, 4, 3]));
  });

  test.each([LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE, LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE])(
    "preserves the unavailable message for %s",
    async (message) => {
      const result = await resolveElectronLocalAttachmentPreview(
        () => refuse(message),
        input,
        failOnReport,
      );
      expect(result).toEqual({ ok: false, message: LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE });
    },
  );

  test("keeps actionable resolver failures visible", async () => {
    const reported: unknown[] = [];
    const result = await resolveElectronLocalAttachmentPreview(
      () => refuse("Reconnect Laptop."),
      input,
      (cause) => reported.push(cause),
    );
    expect(result).toEqual({ ok: false, message: "Reconnect Laptop." });
    expect(reported).toHaveLength(1);
  });

  test.each([{ runnerId, path: " " }, { path: "x" }, { runnerId: "invalid", path: "x" }])(
    "refuses a malformed preview request %p before dispatch",
    async (request) => {
      const result = await resolveElectronLocalAttachmentPreview(
        failOnReport,
        request,
        failOnReport,
      );
      expect(result.ok).toBe(false);
    },
  );

  const protocol = ELECTRON_LOCAL_ATTACHMENT_PREVIEW_PROTOCOL;
  test.each([
    `${protocol}://preview/file.png`,
    `${protocol}://preview/?runnerId=${runnerId}`,
    `${protocol}://other/file.png?runnerId=${runnerId}`,
    `https://preview/file.png?runnerId=${runnerId}`,
    `${protocol}://preview/%?runnerId=${runnerId}`,
    `${protocol}://preview/%20?runnerId=${runnerId}`,
  ])("rejects a malformed direct preview URL %s before reading the file", async (url) => {
    const read = mock(() => Effect.succeed({ bytes: new Uint8Array([1]), name: "file.png" }));
    expect((await register(read)(url)).status).toBe(400);
    expect(read).not.toHaveBeenCalled();
  });

  test.each([
    [LOCAL_ATTACHMENT_NOT_STAGED_MESSAGE, 403],
    [LOCAL_ATTACHMENT_UNAVAILABLE_MESSAGE, 404],
    ["Reconnect Laptop.", 503],
  ] as const)("reports %s without returning file data", async (message, status) => {
    const result = await register(() => refuse(message))(
      `${protocol}://preview/staged.png?runnerId=${runnerId}`,
    );
    expect(result.status).toBe(status);
    expect(await result.text()).toContain(message);
  });
});
