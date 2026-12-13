import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { Effect } from "effect";
import type { LocalAttachmentService } from "../../application/attachments/local-attachment-service";
import { HostOperationError } from "../../effect/host-errors";
import {
  type CreateHostCommandRouterInput,
  createEffectHostCommandRouter,
  toPromiseHostCommandRouter,
} from "../router/host-command-router";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

import { createLocalAttachmentCommandHandlers } from "./local-attachment-command-handlers";

const createHostCommandRouter = (input: Omit<CreateHostCommandRouterInput, "runnerId">) =>
  toPromiseHostCommandRouter(createEffectHostCommandRouter({ runnerId: TEST_RUNNER_ID, ...input }));

const createRecordingLocalAttachmentService = () => {
  const calls: Array<{
    method: keyof LocalAttachmentService;
    input: unknown;
  }> = [];
  const promiseService: LocalAttachmentService = {
    stage(input) {
      return Effect.tryPromise({
        try: async () => {
          calls.push({ method: "stage", input });
          return { path: "/tmp/openducktor-local-attachments/staged.txt" };
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    resolve(input) {
      return Effect.tryPromise({
        try: async () => {
          calls.push({ method: "resolve", input });
          return { path: "/tmp/openducktor-local-attachments/staged.txt" };
        },
        catch: (cause) =>
          new HostOperationError({
            operation: "test.effect",
            message: cause instanceof Error ? cause.message : String(cause),
            cause: cause,
          }),
      });
    },
    readImage(input) {
      calls.push({ method: "readImage", input });
      return Effect.succeed({ mediaType: "image/png" as const, bytesBase64: "iVBORw0KGgo=" });
    },
  };
  const service: LocalAttachmentService = promiseService;
  return { calls, service };
};
describe("createLocalAttachmentCommandHandlers", () => {
  test("routes local attachment commands to the service", async () => {
    const { calls, service } = createRecordingLocalAttachmentService();
    const router = createHostCommandRouter({
      handlers: createLocalAttachmentCommandHandlers(service),
    });
    await expect(
      invokeHostCommand(router, "workspace_stage_local_attachment", {
        runnerId: TEST_RUNNER_ID,
        name: "brief.pdf",
        base64Data: "YnJpZWY=",
      }),
    ).resolves.toEqual({ path: "/tmp/openducktor-local-attachments/staged.txt" });
    await expect(
      invokeHostCommand(router, "workspace_resolve_local_attachment_path", {
        runnerId: TEST_RUNNER_ID,
        path: "brief.pdf",
      }),
    ).resolves.toEqual({ path: "/tmp/openducktor-local-attachments/staged.txt" });
    await expect(
      invokeHostCommand(router, "local_image_read", {
        runnerId: TEST_RUNNER_ID,
        path: "/tmp/shot.png",
      }),
    ).resolves.toEqual({
      mediaType: "image/png",
      bytesBase64: "iVBORw0KGgo=",
    });
    await expect(
      invokeHostCommand(router, "local_image_read", { runnerId: TEST_RUNNER_ID, path: " " }),
    ).rejects.toThrow("The image request needs the absolute path of an image file.");
    expect(calls).toEqual([
      {
        method: "stage",
        input: { name: "brief.pdf", base64Data: "YnJpZWY=" },
      },
      { method: "resolve", input: { path: "brief.pdf" } },
      { method: "readImage", input: { runnerId: TEST_RUNNER_ID, path: "/tmp/shot.png" } },
    ]);
  });
});
