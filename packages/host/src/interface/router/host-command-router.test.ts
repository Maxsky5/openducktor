import { invokeHostCommand } from "../../test-support/invoke-host-command";
import { Effect } from "effect";
import { emptyArtifactSummary } from "@openducktor/workflows/test-support";
import {
  type CreateHostCommandRouterInput,
  createEffectHostCommandRouter,
  toPromiseHostCommandRouter,
} from "./host-command-router";
import { taskCardFixture } from "../../test-support/task-card-fixture";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";

const createHostCommandRouter = (input: Omit<CreateHostCommandRouterInput, "runnerId">) =>
  toPromiseHostCommandRouter(createEffectHostCommandRouter({ runnerId: TEST_RUNNER_ID, ...input }));

describe("createHostCommandRouter", () => {
  test("routes known commands to registered handlers", async () => {
    let receivedArgs: Parameters<
      NonNullable<CreateHostCommandRouterInput["handlers"]["system_get_platform"]>
    >[0];
    const router = createHostCommandRouter({
      handlers: {
        system_get_platform: (args) => {
          receivedArgs = args;
          return Effect.succeed("linux");
        },
      },
    });
    await expect(router.dispatch("system_get_platform", { repoPath: "/repo" })).resolves.toBe(
      "linux",
    );
    expect(receivedArgs).toEqual({ repoPath: "/repo" });
  });
  test("routes the embedded runner and rejects another runner before the handler", async () => {
    const received: unknown[] = [];
    const router = createHostCommandRouter({
      handlers: {
        system_get_platform: (args) => {
          received.push(args);
          return Effect.succeed("linux");
        },
      },
    });

    await expect(
      invokeHostCommand(router, "system_get_platform", { runnerId: TEST_RUNNER_ID }),
    ).resolves.toBe("linux");
    await expect(
      invokeHostCommand(router, "system_get_platform", {
        runnerId: "00000000-0000-4000-8000-000000000002",
      }),
    ).rejects.toThrow("is not available on this host");
    expect(received).toEqual([{ runnerId: TEST_RUNNER_ID }]);
  });
  test("exposes an Effect-native router surface", async () => {
    let receivedArgs: Parameters<
      NonNullable<CreateHostCommandRouterInput["handlers"]["system_get_platform"]>
    >[0];
    const router = createEffectHostCommandRouter({
      runnerId: TEST_RUNNER_ID,
      handlers: {
        system_get_platform: (args) => {
          receivedArgs = args;
          return Effect.succeed("linux");
        },
      },
    });

    await expect(
      Effect.runPromise(router.dispatch("system_get_platform", { repoPath: "/repo" })),
    ).resolves.toBe("linux");
    expect(receivedArgs).toEqual({ repoPath: "/repo" });
  });
  test("preserves valid optional fields in typed handler output", async () => {
    const task = taskCardFixture({
      artifactSummary: emptyArtifactSummary(),
      createdAt: "2026-08-28T00:00:00.000Z",
      id: "task-1",
      issueType: "feature",
      pullRequest: undefined,
      status: "open",
      targetBranch: undefined,
      title: "Add GitHub login",
      updatedAt: "2026-08-28T00:00:00.000Z",
    });
    const router = createHostCommandRouter({
      handlers: {
        tasks_list: () => Effect.succeed([task]),
      },
    });

    await expect(invokeHostCommand(router, "tasks_list")).resolves.toEqual([task]);
  });
  test("rejects unknown commands at the transport boundary", async () => {
    const router = createHostCommandRouter({ handlers: {} });
    await expect(router.dispatch("workspace_missing")).rejects.toThrow(
      "Unknown OpenDucktor host command: workspace_missing",
    );
  });
  test("rejects known commands without a TypeScript host handler", async () => {
    const router = createHostCommandRouter({ handlers: {} });
    await expect(invokeHostCommand(router, "workspace_list")).rejects.toThrow(
      "OpenDucktor TypeScript host command is not registered: workspace_list",
    );
  });
  test("runs the configured dispose hook", async () => {
    let disposed = false;
    const router = createHostCommandRouter({
      dispose() {
        return Effect.sync(() => {
          disposed = true;
        });
      },
      handlers: {},
    });
    await router.dispose();
    expect(disposed).toBe(true);
  });
});
