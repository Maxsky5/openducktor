import { expect, test } from "bun:test";
import type { HostEventEnvelope } from "@openducktor/contracts";
import { BufferedHostEventStream } from "./host-event-bus";
import { liveSessionStreamEventName } from "@openducktor/host-client";
import { TEST_RUNNER_ID } from "../../host/src/test-support/runner-id";

const liveEvent = (workspaceId: string, index: number): HostEventEnvelope => ({
  channel: "openducktor://agent-session-live-event",
  payload: {
    type: "fault",
    runnerId: TEST_RUNNER_ID,
    workspaceId,
    operation: "test",
    message: `fault ${index}`,
  },
});

/** The retained size of one test event: its host channel frame. */
const frameBytes = (envelope: HostEventEnvelope): number => {
  const probe = new BufferedHostEventStream();
  probe.emit(envelope, () => {});
  const [event] = probe.replayAfter(0).events;
  if (!event) throw new Error("The probe retained no event.");
  return event.frame.byteLength;
};

test("a byte limit evicts large events and reports their gap", () => {
  const host = new BufferedHostEventStream({
    events: 100,
    bytes: frameBytes(liveEvent("repo", 0)) * 2,
    totalBytes: 1024 * 1024,
  });
  for (let index = 0; index < 4; index++) host.emit(liveEvent("repo", index), () => {});

  const replay = host.replayAfter(0);
  expect(replay.events.map((event) => event.id)).toEqual([3, 4]);
  expect(replay.gaps).toEqual([
    liveSessionStreamEventName({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }),
  ]);
  expect(host.replayAfter(2).gaps).toEqual([]);
});

test("a total byte limit evicts the oldest events of any event name", () => {
  const eventBytes = frameBytes(liveEvent("a", 0));
  const host = new BufferedHostEventStream({
    events: 100,
    bytes: 1024 * 1024,
    totalBytes: eventBytes * 3,
  });
  host.emit(liveEvent("a", 0), () => {});
  host.emit(liveEvent("b", 1), () => {});
  host.emit(liveEvent("a", 2), () => {});
  host.emit(liveEvent("c", 3), () => {});
  host.emit(liveEvent("c", 4), () => {});

  const replay = host.replayAfter(0);
  expect(replay.events.map((event) => event.id)).toEqual([3, 4, 5]);
  expect(replay.gaps.toSorted()).toEqual(
    [
      liveSessionStreamEventName({ runnerId: TEST_RUNNER_ID, workspaceId: "a" }),
      liveSessionStreamEventName({ runnerId: TEST_RUNNER_ID, workspaceId: "b" }),
    ].toSorted(),
  );
  expect(host.replayAfter(2).gaps).toEqual([]);
});

test("keeps accurate replay order and gaps after compacting more than 1024 evictions", () => {
  const host = new BufferedHostEventStream({
    events: 8,
    bytes: 1024 * 1024,
    totalBytes: 4 * 1024 * 1024,
  });
  for (let index = 0; index < 1500; index++) {
    host.emit(liveEvent("repo", index), () => {});
  }

  const replay = host.replayAfter(0);
  expect(replay.events.map((event) => event.id)).toEqual([
    1493, 1494, 1495, 1496, 1497, 1498, 1499, 1500,
  ]);
  expect(replay.gaps).toEqual([
    liveSessionStreamEventName({ runnerId: TEST_RUNNER_ID, workspaceId: "repo" }),
  ]);
  expect(host.replayAfter(1492).gaps).toEqual([]);
  expect(host.replayAfter(1498).events.map((event) => event.id)).toEqual([1499, 1500]);
});
