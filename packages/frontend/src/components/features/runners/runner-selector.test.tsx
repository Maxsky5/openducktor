import { expect, mock, test } from "bun:test";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import { RuntimeDefinitionsContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { HostRuntimeStatusContext } from "@openducktor/frontend-core/sessions/session-contexts";
import { testRunnerChoice } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createRuntimeDefinitionsContextValue } from "@openducktor/frontend-core/test-support/runtime-hook-harness";
import {
  createHostRuntimeStatusContextValue,
  createHostRuntimeStatusFixture,
} from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { QueryProvider } from "@/test-utils/query-provider";
import { RunnerSelector } from "./runner-selector";

const setup = ({
  showRunner = true,
  lost = false,
  lockedReason,
}: { showRunner?: boolean; lost?: boolean; lockedReason?: string } = {}) => {
  const base = testRunnerChoice();
  const local = base.options[0]!;
  const studio = {
    ...local,
    runnerId: crypto.randomUUID(),
    displayName: "Studio",
    status: "offline" as const,
  };
  const server = { ...local, runnerId: crypto.randomUUID(), displayName: "Server" };
  const spare = { ...local, runnerId: crypto.randomUUID(), displayName: "Spare" };
  const select = mock<(runnerId: string | null) => void>(() => {});
  const healthy = createHostRuntimeStatusContextValue();
  const failed = createHostRuntimeStatusContextValue({
    statusByKind: { opencode: createHostRuntimeStatusFixture({ state: "error" }) },
  });
  const status = {
    ...healthy,
    forRunner: (id: string) => (id === server.runnerId ? failed : healthy),
  };
  const connection = createTestClientConnection(
    lost
      ? {
          host: createTestHostConnection({
            connectionState: { getSnapshot: () => "reconnecting", subscribe: () => () => {} },
          }),
        }
      : {},
  );
  const view = render(
    <QueryProvider connection={connection}>
      <RuntimeDefinitionsContext
        value={createRuntimeDefinitionsContextValue({
          runtimeDefinitions: [OPENCODE_RUNTIME_DESCRIPTOR],
        })}
      >
        <HostRuntimeStatusContext value={status}>
          <RunnerSelector
            lockedReason={lockedReason}
            choice={{ ...base, showRunner, select, options: [local, spare, studio, server] }}
          />
        </HostRuntimeStatusContext>
      </RuntimeDefinitionsContext>
    </QueryProvider>,
  );
  return { view, select, studio };
};

test("the list opens on the current runner, before the runners that need attention", () => {
  const { view, select, studio } = setup();
  try {
    const trigger = screen.getByRole("button", { name: "Runner" });
    expect(trigger.getAttribute("aria-description")).toBe(
      "This computer, Online. 2 others need attention",
    );
    expect(trigger.textContent).toContain("2 others need attention");
    fireEvent.click(trigger);
    const options = within(screen.getByRole("listbox")).getAllByRole("option");
    expect(options.map((option) => option.getAttribute("aria-label"))).toEqual([
      "This computer Online",
      "Studio Offline",
      "Server 1 runtime error",
      "Spare Online",
    ]);
    // Enter right after the list opens must not switch to another runner.
    expect(options[0]!.getAttribute("aria-selected")).toBe("true");
    // The Unplug icon shows this state in place of a text.
    expect(options[1]!.textContent).not.toContain("Offline");
    fireEvent.click(options[1]!);
    expect(select).toHaveBeenCalledWith(studio.runnerId);
    expect(screen.queryByRole("listbox")).toBeNull();
  } finally {
    view.unmount();
  }
});

test("a locked selector opens, tells why, and changes nothing", () => {
  const { view, select } = setup({ lockedReason: "Save your changes first." });
  try {
    fireEvent.click(screen.getByRole("button", { name: "Runner" }));
    expect(within(screen.getByRole("dialog")).getByText("Save your changes first.")).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: "Studio Offline" }));
    expect(select).not.toHaveBeenCalled();
  } finally {
    view.unmount();
  }
});

test("a lost host connection does not blame the runners", () => {
  const { view } = setup({ lost: true });
  try {
    expect(screen.getByRole("button", { name: "Runner" }).getAttribute("aria-description")).toBe(
      "This computer, Online",
    );
  } finally {
    view.unmount();
  }
});

test("the selector takes no place when the runner needs no label", () => {
  const { view } = setup({ showRunner: false });
  try {
    expect(view.container.childElementCount).toBe(0);
  } finally {
    view.unmount();
  }
});
