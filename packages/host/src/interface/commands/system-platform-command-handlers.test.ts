import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { describe, expect, test } from "bun:test";
import {
  type CreateHostCommandRouterInput,
  createEffectHostCommandRouter,
  toPromiseHostCommandRouter,
} from "../router/host-command-router";
import { createSystemPlatformCommandHandlers } from "./system-platform-command-handlers";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

const createHostCommandRouter = (input: Omit<CreateHostCommandRouterInput, "runnerId">) =>
  toPromiseHostCommandRouter(createEffectHostCommandRouter({ runnerId: TEST_RUNNER_ID, ...input }));

describe("createSystemPlatformCommandHandlers", () => {
  test("routes system_get_platform to the validated platform source", async () => {
    const router = createHostCommandRouter({
      handlers: createSystemPlatformCommandHandlers(() => "linux"),
    });

    await expect(
      invokeHostCommand(router, "system_get_platform", { runnerId: TEST_RUNNER_ID }),
    ).resolves.toBe("linux");
  });

  test("rejects unsupported host platforms with an actionable validation error", async () => {
    const router = createHostCommandRouter({
      handlers: createSystemPlatformCommandHandlers(() => "freebsd"),
    });

    await expect(
      invokeHostCommand(router, "system_get_platform", { runnerId: TEST_RUNNER_ID }),
    ).rejects.toThrow(
      "Unsupported OpenDucktor app platform: freebsd. Supported platforms are win32, linux, and darwin.",
    );
  });
});
