import { afterEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { SettingsFileError } from "../../../effect/host-errors";
import type { RunnerCoreLink } from "../../../test-support/runner-core-link";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { createRunnerLocalToolsTestDouble } from "../../../test-support/runner-machine-test-ports";
import { relayRunnerCommands } from "../../../test-support/relay-runner-commands";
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
  return {
    ...relayRunnerCommands(link),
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
