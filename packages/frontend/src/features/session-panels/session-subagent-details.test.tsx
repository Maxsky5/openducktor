import { expect, mock, test } from "bun:test";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { fireEvent, render } from "@testing-library/react";
import { nativeRow } from "./session-child-rows";
import { SessionSubagentDetails } from "./session-subagent-details";

const parent = {
  runnerId: TEST_RUNNER_ID,
  runtimeKind: "codex" as const,
  workingDirectory: "/repo",
  externalSessionId: "parent",
};

const rows = Array.from({ length: 27 }, (_value, index) =>
  nativeRow(
    {
      kind: "subagent",
      partId: `part-${index}`,
      correlationKey: `call-${index}`,
      status: "completed",
      description: `Task ${index}`,
      externalSessionId: `child-${index}`,
      startedAtMs: 1_000,
      endedAtMs: 4_000,
    },
    parent,
  ),
);

test("shows five subagents, then adds up to twenty at each press", () => {
  const openTab = mock(() => {});
  const view = render(<SessionSubagentDetails rows={rows} onOpen={() => {}} onOpenTab={openTab} />);
  expect(view.getAllByRole("listitem")).toHaveLength(5);
  expect(view.getByText("Task 0")).toBeTruthy();
  expect(view.getAllByText("3.0s")).toHaveLength(5);

  fireEvent.click(view.getByRole("button", { name: "Show 20 more" }));
  fireEvent.click(view.getByRole("button", { name: "Show 2 more" }));
  expect(view.queryByRole("button", { name: /more$/ })).toBeNull();

  fireEvent.click(view.getByRole("button", { name: "Open Subagents tab" }));
  expect(openTab).toHaveBeenCalledTimes(1);
});

test("shows no tab button on a page without panels", () => {
  const view = render(
    <SessionSubagentDetails rows={rows.slice(0, 2)} onOpen={undefined} onOpenTab={undefined} />,
  );
  expect(view.queryByRole("button", { name: "Open Subagents tab" })).toBeNull();
  expect(view.queryByRole("button", { name: /more$/ })).toBeNull();
});
