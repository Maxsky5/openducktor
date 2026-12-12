import { describe, expect, test } from "bun:test";
import { toNotificationStatus } from "./session-notification-builder";

describe("toNotificationStatus", () => {
  test("keeps the label of a Markdown link, so a long session link does not cut the text", () => {
    const link = `openducktor://session?workspace=lab&kind=workspace&session=${"a".repeat(36)}`;
    expect(toNotificationStatus(`Session:\n[Queue receiver](${link})  replied **PONG**.`)).toBe(
      "Session: Queue receiver replied **PONG**.",
    );
    expect(toNotificationStatus("x".repeat(300))).toHaveLength(240);
  });
});
