import { describe, expect, test } from "bun:test";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import type { NotificationNavigationTarget } from "@openducktor/contracts";
import { renderHook } from "@testing-library/react";
import { isShownInPanel, usePanelShownSession } from "./panel-shown-sessions";

const target = (externalSessionId: string): NotificationNavigationTarget => ({
  type: "agent_session",
  workspaceId: "workspace-1",
  session: {
    runnerId: TEST_RUNNER_ID,
    externalSessionId,
    runtimeKind: "opencode",
    workingDirectory: "/repo",
  },
});

describe("panel shown sessions", () => {
  test("holds a session while a shown panel shows it, until the last panel lets it go", () => {
    const first = renderHook(({ shown }) => usePanelShownSession("session-1", shown), {
      initialProps: { shown: true },
    });
    const second = renderHook(() => usePanelShownSession("session-1", true));
    expect(isShownInPanel(target("session-1"))).toBe(true);
    expect(isShownInPanel(target("session-2"))).toBe(false);

    first.rerender({ shown: false });
    expect(isShownInPanel(target("session-1"))).toBe(true);
    second.unmount();
    expect(isShownInPanel(target("session-1"))).toBe(false);
    first.unmount();
  });

  test("never matches a target without a session", () => {
    const panel = renderHook(() => usePanelShownSession("session-1", true));
    expect(isShownInPanel({ type: "notification_settings" })).toBe(false);
    panel.unmount();
  });
});
