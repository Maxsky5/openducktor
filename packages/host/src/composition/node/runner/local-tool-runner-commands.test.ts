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

  test("relays the resources of the runner machine", async () => {
    const volume = { id: "root", name: "/", freeBytes: 4, totalBytes: 1_000 };
    let busy = 0;
    const tools = await openLocalTools({
      machineResources: {
        readLoad: () =>
          Effect.sync(() => {
            busy += 25;
            return {
              cpuTicks: { value: { busy, total: busy * 4 } },
              memory: { value: { totalBytes: 100, availableBytes: 40 } },
              memoryPressure: { error: "No pressure data." },
            };
          }),
        readVolume: () => Effect.succeed(volume),
        listWslDrives: () => Effect.succeed(null),
      },
    });
    expect(await tools.invoke("runner_resources_read")).toEqual({
      cpu: { status: "ok", value: { usedPercent: 25 } },
      memory: { status: "ok", value: { usedBytes: 60, totalBytes: 100 } },
      memoryAlerts: { status: "unavailable", reason: "No pressure data." },
      wsl: false,
      disks: [
        {
          id: "root",
          name: "/",
          space: { status: "ok", value: { freeBytes: 4, totalBytes: 1_000 } },
        },
      ],
      unreadLists: [],
      alerts: [
        {
          kind: "disk",
          disk: { id: "root", name: "/" },
          startedAtMs: null,
          freeBytes: 4,
        },
      ],
    });
  });
});
