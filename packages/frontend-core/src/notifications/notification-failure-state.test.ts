import { describe, expect, test } from "bun:test";
import type { NotificationDispatchFailure } from "./notification-policy";
import {
  clearNotificationFailure,
  createNotificationFailureState,
  recordNotificationFailure,
  selectNotificationFailure,
} from "./notification-failure-state";

const failure = (
  occurrenceId: string,
  message = "OS notification permission is denied.",
): NotificationDispatchFailure => ({
  channel: "os",
  kind: "agent.session_idle",
  workspaceId: "workspace-1",
  occurrenceId,
  message,
});

describe("notification failure state", () => {
  test("keeps a sound error visible while OS permission is missing", () => {
    const permission = { ...failure("permission"), osStatus: "denied" as const };
    const sound = { ...failure("sound"), channel: "sound" as const };
    const state = recordNotificationFailure(
      recordNotificationFailure(createNotificationFailureState(), permission),
      sound,
    );

    expect(selectNotificationFailure(state)).toBe(sound);
    expect(selectNotificationFailure(clearNotificationFailure(state, "sound"))).toBe(permission);
  });

  test.each([
    ["denied", "failed"],
    ["failed", "denied"],
  ] as const)("replaces OS status %s with %s without waiting for success", (before, after) => {
    const current = { ...failure("before"), osStatus: before };
    const next = { ...failure("after"), osStatus: after };
    const state = recordNotificationFailure(createNotificationFailureState(), current);

    expect(selectNotificationFailure(recordNotificationFailure(state, next))).toBe(next);
  });

  test("keeps sound failures until sound succeeds without clearing OS failures", () => {
    const sound = { ...failure("sound-failed"), channel: "sound" as const };
    const state = recordNotificationFailure(createNotificationFailureState(), sound);
    expect(selectNotificationFailure(clearNotificationFailure(state, "os"))).toBe(sound);
    expect(selectNotificationFailure(clearNotificationFailure(state, "sound"))).toBeNull();
    const os = failure("os-failed");
    expect(
      selectNotificationFailure(
        clearNotificationFailure(recordNotificationFailure(state, os), "sound"),
      ),
    ).toBe(os);
  });

  test("keeps one state for repeated failures with the same cause", () => {
    const current = failure("occurrence-1");
    const state = recordNotificationFailure(createNotificationFailureState(), current);

    expect(
      selectNotificationFailure(recordNotificationFailure(state, failure("occurrence-2"))),
    ).toBe(current);
  });

  test("keeps the active state when the failure cause changes", () => {
    const current = failure("occurrence-1");
    const next = failure("occurrence-2", "The OS notification service failed.");
    const state = recordNotificationFailure(createNotificationFailureState(), current);

    expect(selectNotificationFailure(recordNotificationFailure(state, next))).toBe(current);
  });

  test("starts a new state after a successful delivery clears the failure", () => {
    const next = failure("occurrence-2");
    const cleared = clearNotificationFailure(
      recordNotificationFailure(createNotificationFailureState(), failure("occurrence-1")),
      "os",
    );

    expect(selectNotificationFailure(recordNotificationFailure(cleared, next))).toBe(next);
  });

  test("keeps a coordination failure when OS delivery succeeds", () => {
    const coordinationFailure = {
      ...failure("coordination-failure"),
      channel: "coordination" as const,
    };
    const state = recordNotificationFailure(createNotificationFailureState(), coordinationFailure);

    expect(selectNotificationFailure(clearNotificationFailure(state, "os"))).toBe(
      coordinationFailure,
    );
  });

  test("shows a later OS failure after coordination recovers", () => {
    const coordinationFailure = {
      ...failure("coordination-failure"),
      channel: "coordination" as const,
    };
    const withCoordinationFailure = recordNotificationFailure(
      createNotificationFailureState(),
      coordinationFailure,
    );
    const recovered = clearNotificationFailure(withCoordinationFailure, "coordination");
    const osFailure = failure("os-failure");

    expect(selectNotificationFailure(recordNotificationFailure(recovered, osFailure))).toBe(
      osFailure,
    );
  });
});
