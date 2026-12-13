import { RELAYED_RUNNER_COMMANDS } from "@openducktor/contracts";
import { afterEach, describe, expect, test } from "bun:test";
import type { HostCommandArgs } from "@openducktor/contracts";
import { Effect } from "effect";
import { SettingsFileError } from "../../../effect/host-errors";
import { hostErrorResponse } from "../../../interface/router/host-invoke-failure";
import type { RunnerCoreLink } from "../../../test-support/runner-core-link";
import { createEffectHostCommandRouter } from "../../../interface/router/host-command-router";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { TEST_RUNNER_ID } from "../../../test-support/runner-id";
import { createRunnerLocalToolsTestDouble } from "../../../test-support/runner-machine-test-ports";
import { createRunnerCommandRelay } from "../../../interface/runner-link/server/runner-command-relay";
import type { NodeRunnerLocalTools } from "./local-tool-runner-commands";

const links: RunnerCoreLink[] = [];

afterEach(() => {
  for (const link of links.splice(0)) link.close();
});

type ServerRequests = NonNullable<Parameters<typeof openRunnerCoreLink>[2]>;

/** A server router that relays the local tool commands to a runner core with these tools. */
const openLocalTools = async (
  tools: Partial<NodeRunnerLocalTools>,
  serverRequests: ServerRequests = {},
) => {
  const link = await openRunnerCoreLink(
    { localTools: createRunnerLocalToolsTestDouble(tools) },
    undefined,
    serverRequests,
  );
  links.push(link);
  const server = createEffectHostCommandRouter({
    runnerId: TEST_RUNNER_ID,
    handlers: createRunnerCommandRelay(link, RELAYED_RUNNER_COMMANDS),
  });
  return {
    invoke: (command: string, args: Exclude<HostCommandArgs, undefined>) =>
      Effect.runPromise(server.dispatch(command, { runnerId: TEST_RUNNER_ID, ...args })),
    /** The error response that the client gets for a failed command. */
    failure: async (command: string, args: Exclude<HostCommandArgs, undefined>) => {
      const failure = await Effect.runPromise(
        Effect.flip(server.dispatch(command, { runnerId: TEST_RUNNER_ID, ...args })),
      );
      // The server keeps the runner failure, so the client gets the response of the runner.
      expect(failure).toMatchObject({
        _tag: "HostOperationError",
        cause: { _tag: "RunnerOperationError" },
      });
      return hostErrorResponse(failure);
    },
  };
};

describe("local tool runner commands", () => {
  test("lists processes with the server catalog and relays a failed catalog read", async () => {
    const tools = await openLocalTools(
      {
        processInspector: {
          ...createRunnerLocalToolsTestDouble().processInspector,
          listProcesses: () => Effect.succeed([]),
          inspectProcesses: () => Effect.succeed([]),
          stopMode: () => Effect.succeed("instance"),
          readStandardInputs: () => Effect.succeed([]),
        },
        toolDiscovery: {
          ...createRunnerLocalToolsTestDouble().toolDiscovery,
          resolveToolPath: () => Effect.succeed("/usr/local/bin/bun"),
        },
      },
      {
        "settings.catalogSnapshotRead": () =>
          Effect.succeed({ catalogRevision: 1, workspaces: [], workspaceOrder: [] }),
      },
    );
    expect(await tools.invoke("workspace_processes_list", {})).toEqual({ groups: [], issues: [] });

    const broken = await openLocalTools(
      {},
      {
        "settings.catalogSnapshotRead": () =>
          Effect.fail(
            new SettingsFileError({
              reason: "invalid",
              path: "/config/config.json",
              message: "Correct config.json and restart OpenDucktor.",
            }),
          ),
      },
    );
    expect(
      await broken.failure("workspace_process_stop", {
        workspaceId: "repo",
        checkoutPath: "/repo",
        processRefs: ["4242:1700000000"],
      }),
    ).toMatchObject({ message: "Correct config.json and restart OpenDucktor." });
  });
});
