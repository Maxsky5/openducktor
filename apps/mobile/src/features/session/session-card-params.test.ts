import { describe, expect, test } from "bun:test";
import { formatSessionId } from "@openducktor/contracts";
import { parseSessionCardParams } from "./session-card-params";

describe("session card params", () => {
  test("reads the session of the chip that opened the card", () => {
    const sessionId = formatSessionId({
      kind: "task",
      taskId: "odt-42",
      externalSessionId: "ses-9",
    });
    expect(parseSessionCardParams({ workspaceId: "ws-1", sessionId })).toEqual({
      workspaceId: "ws-1",
      kind: "task",
      taskId: "odt-42",
      externalSessionId: "ses-9",
    });
  });

  test("reads no session from a malformed address", () => {
    expect(parseSessionCardParams({ workspaceId: "ws-1", sessionId: "nope" })).toBeNull();
    expect(parseSessionCardParams({ sessionId: "chat:c-1" })).toBeNull();
  });
});
