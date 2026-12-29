import "../test-support/dom-environment";
import { expect, test } from "bun:test";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { HostRuntimeStatusContext } from "../sessions/session-contexts";
import { createRuntimeDefinitionsContextValue } from "../test-support/runtime-hook-harness";
import { createHostRuntimeStatusContextValue } from "../test-support/shared-test-fixtures";
import { RuntimeDefinitionsContext, useAreRuntimesPending } from "./app-state-contexts";

test("runtimes stay pending only while the first read of their own runner runs", () => {
  const ready = createHostRuntimeStatusContextValue();
  const states = new Map([
    ["loading", createHostRuntimeStatusContextValue({ isCurrent: false, isLoading: true })],
    ["offline", createHostRuntimeStatusContextValue({ isCurrent: false, readError: "Offline" })],
  ]);
  const status = { ...ready, forRunner: (runnerId: string) => states.get(runnerId) ?? ready };
  const definitions = createRuntimeDefinitionsContextValue();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <RuntimeDefinitionsContext value={definitions}>
      <HostRuntimeStatusContext value={status}>{children}</HostRuntimeStatusContext>
    </RuntimeDefinitionsContext>
  );
  const pending = (runnerId: string) =>
    renderHook(() => useAreRuntimesPending(runnerId), { wrapper }).result.current;

  expect(pending("loading")).toBe(true);
  expect(pending("offline")).toBe(false);
  expect(pending("ready")).toBe(false);
  expect(renderHook(() => useAreRuntimesPending("loading")).result.current).toBe(false);
});
