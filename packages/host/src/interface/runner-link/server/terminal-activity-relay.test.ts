import { expect, test } from "bun:test";
import {
  TERMINAL_PROTOCOL_VERSION as version,
  type TerminalActivityMessage,
} from "@openducktor/contracts";
import { createTerminalActivityRelay } from "./terminal-activity-relay";

test("the snapshot includes all runner replies, including a disconnect during observation", () => {
  const events: TerminalActivityMessage[] = [];
  const relay = createTerminalActivityRelay((message) => events.push(message));
  relay.start(["a", "b"]);
  for (const runnerId of ["a", "b"]) {
    relay.receive(runnerId, { version, type: "activity_snapshot_start" });
    relay.receive(runnerId, {
      version,
      type: "activity_updated",
      runnerId,
      activity: {
        command: "build",
        summary: {
          terminalId: "same",
          context: {},
          startedBy: "user",
          lifecycle: "running",
          label: "Build",
          createdAt: "today",
          initialWorkingDir: "/repo",
          exit: null,
        },
      },
    });
  }
  relay.receive("a", { version, type: "activity_snapshot_end" });
  expect(events.map((frame) => frame.type)).toEqual([
    "activity_snapshot_start",
    "activity_updated",
    "activity_updated",
  ]);
  relay.disconnect("b");
  expect(events.slice(-2)).toEqual([
    { type: "activity_removed", runnerId: "b", version, terminalId: "same" },
    { version, type: "activity_snapshot_end" },
  ]);
  relay.disconnect("a");
  expect(events.at(-1)).toMatchObject({
    type: "activity_removed",
    runnerId: "a",
    terminalId: "same",
  });
});
