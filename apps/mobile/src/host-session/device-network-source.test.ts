import { expect, test } from "bun:test";
import { createNetworkSource } from "./device-network-source";
import {
  type AppActivity,
  type DeviceNetwork,
  startLifecycleController,
} from "./lifecycle-controller";
import { manualSource } from "../test-support/manual-source";

const offline = { isConnected: false, type: "NONE" };
const cellular = { isConnected: true, type: "CELLULAR" };

const setup = () => {
  const events = manualSource<DeviceNetwork>(offline);
  const reads: PromiseWithResolvers<DeviceNetwork>[] = [];
  const network = createNetworkSource(() => {
    const read = Promise.withResolvers<DeviceNetwork>();
    reads.push(read);
    return read.promise;
  }, events.subscribe);
  return { network, events, reads };
};

test.each([
  [cellular, offline],
  [offline, cellular],
])("a live link event wins over an older read (%o)", async (live, stale) => {
  const { network, events, reads } = setup();
  const seen: DeviceNetwork[] = [];
  network.subscribe((value) => seen.push(value));
  events.emit(live);
  network.refresh();
  events.emit(live);
  for (const read of reads) read.resolve(stale);
  await Promise.all(reads.map((read) => read.promise));
  expect(network.current()).toEqual(live);
  expect(seen).toEqual([live]);
});

test("a new foreground shares a fresh read and ignores the last period's result", async () => {
  const { network, reads } = setup();
  network.invalidate();
  network.refresh();
  network.refresh();
  expect(reads).toHaveLength(2);
  reads[0]!.resolve(offline);
  await reads[0]!.promise;
  expect(network.current().isConnected).toBe(true);
  reads[1]!.resolve(cellular);
  await reads[1]!.promise;
  expect(network.current()).toEqual(cellular);
});

test("a background launch reads the link again on the first foreground", async () => {
  const { network, reads } = setup();
  const activity = manualSource<AppActivity>("background");
  const controller = startLifecycleController(
    activity,
    network,
    {
      remote: {
        setActive: () => {},
        retry: async () => {},
        readState: () => ({ status: "connected", generation: 1 }),
        subscribeState: () => () => {},
        confirmEventStream: async () => true,
      },
      saveDrafts: async () => {},
      onDraftSaveFailure: () => {},
    },
    0,
  );
  try {
    activity.emit("foreground");
    expect(reads).toHaveLength(2);
    reads[1]!.resolve(cellular);
    reads[0]!.resolve(offline);
    await Promise.all(reads.map((read) => read.promise));
    expect(network.current()).toEqual(cellular);
    expect(controller.deviceOnline()).toBe(true);
  } finally {
    controller.stop();
  }
});
