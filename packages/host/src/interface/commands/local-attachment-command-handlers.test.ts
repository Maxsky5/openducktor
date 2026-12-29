import { expect, test } from "bun:test";
import { Effect } from "effect";
import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { unexpectedEffectCall } from "../../test-support/service-test-doubles";
import { createEffectHostCommandRouter } from "../router/host-command-router";
import { createLocalAttachmentCommandHandlers } from "./local-attachment-command-handlers";

test("refuses a blank image path before it reads a file", async () => {
  const router = createEffectHostCommandRouter({
    runnerId: TEST_RUNNER_ID,
    handlers: createLocalAttachmentCommandHandlers({
      stage: unexpectedEffectCall("attachments", "stage"),
      resolve: unexpectedEffectCall("attachments", "resolve"),
      readImage: unexpectedEffectCall("attachments", "readImage"),
    }),
  });
  const failure = await Effect.runPromise(
    Effect.flip(
      invokeHostCommand(router, "local_image_read", { runnerId: TEST_RUNNER_ID, path: " " }),
    ),
  );
  expect(failure.message).toBe("The image request needs the absolute path of an image file.");
});
