import "../test-support/dom-environment";
import { expect, jest, mock, onTestFinished, test } from "bun:test";
import {
  type MachineResources,
  RUNNER_RESOURCES_CAPABILITY,
  type RunnersListResult,
} from "@openducktor/contracts";
import type { RunnerChangeListener } from "../connection/host-connection";
import { createRuntimeHookHarness } from "../test-support/runtime-hook-harness";
import {
  machineResourcesFixture,
  memoryAlertFixture,
} from "../test-support/machine-resources-fixture";
import {
  TEST_RUNNER_ID,
  testRunnersList,
  withRunnerResources,
} from "../test-support/runner-fixture";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../test-support/test-client-connection";
import { type RunnerResourcesState, useRunnerResources } from "./runner-resources";

type RefreshProps = { refreshMs: number | false };

const mount = async ({
  list = withRunnerResources(),
  supported = true,
  read = async () => machineResourcesFixture(),
}: {
  list?: RunnersListResult;
  supported?: boolean;
  read?: () => Promise<MachineResources>;
} = {}) => {
  const runnerResourcesRead = mock(read);
  let listener: RunnerChangeListener | undefined;
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      hasCapability: (capability) => supported || capability !== RUNNER_RESOURCES_CAPABILITY,
      subscribeRunnerChanges: async (next) => {
        listener = next;
        return () => {};
      },
      client: { runnersList: async () => list, runnerResourcesRead },
    }),
  });
  const initialProps: RefreshProps = { refreshMs: 50 };
  const harness = createRuntimeHookHarness(
    ({ refreshMs }: RefreshProps) => useRunnerResources(TEST_RUNNER_ID, refreshMs),
    initialProps,
    { connection },
  );
  onTestFinished(async () => {
    await harness.unmount();
    await connection.dispose();
  });
  await harness.mount();
  const changeRunner = (change: Partial<RunnersListResult["runners"][number]>) => {
    list = {
      ...list,
      revision: list.revision + 1,
      runners: list.runners.map((row) => ({ ...row, ...change })),
    };
    return harness.run(() =>
      listener!({ channel: "openducktor://runners-changed", payload: list }),
    );
  };
  return { harness, runnerResourcesRead, changeRunner };
};
const isReady = (state: RunnerResourcesState) => state.kind === "ready";

test.each([
  ["a host without resources", { supported: false }, "none"],
  ["a runner that needs an update", { list: testRunnersList() }, "runner_update_required"],
] as const)("%s starts no read", async (_name, options, kind) => {
  const { harness, runnerResourcesRead } = await mount(options);
  await harness.waitFor((state) => state.kind === kind);
  expect(runnerResourcesRead).not.toHaveBeenCalled();
});

test("reads again at its interval, and a failed read keeps the alerts without a value", async () => {
  let failing = false;
  const { harness } = await mount({
    read: async () => {
      if (failing) throw new Error("The module is missing.");
      return machineResourcesFixture({ alerts: [memoryAlertFixture()] });
    },
  });
  await harness.waitFor(isReady);
  failing = true;
  await harness.waitFor((state) => state.kind === "failed");
  const failed: RunnerResourcesState = {
    kind: "failed",
    reason: "The module is missing.",
    last: machineResourcesFixture({ alerts: [{ ...memoryAlertFixture(), freeBytes: null }] }),
  };
  expect(harness.getLatest()).toEqual(failed);
});

test("a runner that leaves takes its values with it, and its return reads at once", async () => {
  const { harness, runnerResourcesRead, changeRunner } = await mount({
    read: async () => machineResourcesFixture({ alerts: [memoryAlertFixture()] }),
  });
  await harness.waitFor(isReady);
  await harness.update({ refreshMs: 60_000 });
  await changeRunner({ status: "offline", instanceId: null });
  await harness.waitFor((state) => state.kind === "none");
  const pending = Promise.withResolvers<MachineResources>();
  runnerResourcesRead.mockImplementation(() => pending.promise);
  await changeRunner({ status: "online", instanceId: "next" });
  await harness.waitFor((state) => state.kind === "loading");
  expect(harness.getLatest()).toEqual({ kind: "loading", last: undefined });
  await harness.run(() => pending.resolve(machineResourcesFixture()));
  await harness.waitFor(isReady);
});

test("a failure that comes after four seconds shows its reason", async () => {
  const pending = Promise.withResolvers<MachineResources>();
  const { harness } = await mount({ read: () => pending.promise });
  await harness.waitFor((state) => state.kind === "loading");
  const lateBy = Date.now() + 4_600 - performance.now();
  const clock = jest.spyOn(Date, "now").mockImplementation(() => lateBy + performance.now());
  onTestFinished(() => clock.mockRestore());
  await harness.run(() => pending.reject(new Error("Runner read timed out")));
  await harness.waitFor((state) => state.kind === "failed");
  expect(harness.getLatest()).toEqual({
    kind: "failed",
    reason: "Runner read timed out",
    last: undefined,
  });
});

test("a value expires four seconds after its request, and its alerts stay without it", async () => {
  const { harness } = await mount({
    read: async () => machineResourcesFixture({ alerts: [memoryAlertFixture()] }),
  });
  await harness.waitFor(isReady);
  await harness.update({ refreshMs: false });
  const now = Date.now();
  const clock = jest.spyOn(Date, "now").mockReturnValue(now + 4_001);
  onTestFinished(() => clock.mockRestore());
  await harness.update({ refreshMs: false });
  expect(harness.getLatest()).toEqual({
    kind: "loading",
    last: machineResourcesFixture({ alerts: [{ ...memoryAlertFixture(), freeBytes: null }] }),
  });
});
