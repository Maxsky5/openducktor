import { expect, test } from "bun:test";
import { act, render, waitFor, within } from "@testing-library/react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import {
  TEST_RUNNER_ID,
  testRunnersList,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { runnerQueryKeys, useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import { createTextSegment } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { QueryProvider } from "@/test-utils/query-provider";
import { TaskRunnerOwner } from "./runner-owner";
import { RunnerHistoryUnavailable } from "./runner-history-unavailable";

test("the saved owner and draft stay visible during an outage", async () => {
  const connection = createTestClientConnection();
  const list = testRunnersList();
  const laptop = { ...list.runners[0]!, displayName: "Laptop", kind: "remote" as const };
  const identity = { workspaceId: "workspace", workspaceSessionId: "chat-1" };
  const task = { runnerId: TEST_RUNNER_ID };
  const View = () => {
    const owner = useRunnerSelection(undefined, task);
    return (
      <>
        <TaskRunnerOwner task={task} />
        <TaskRunnerOwner task={{ runnerId: null, pendingRunnerId: TEST_RUNNER_ID }} />
        {!owner.ready ? <RunnerHistoryUnavailable owner={owner} identity={identity} /> : null}
      </>
    );
  };
  const publish = (status: "offline" | "online", revision: number) =>
    connection.queryClient.setQueryData(runnerQueryKeys.list, {
      ...list,
      revision,
      runners: [
        { ...laptop, status },
        { ...list.runners[0]!, runnerId: crypto.randomUUID() },
      ],
    });
  publish("offline", 1);
  connection.drafts.chat.set(identity, null, { segments: [createTextSegment("Keep these notes")] });
  const view = render(
    <QueryProvider connection={connection}>
      <View />
    </QueryProvider>,
  );
  try {
    const inside = within(view.container);
    expect(inside.getByRole("status").textContent).toContain("Laptop is offline");
    expect(inside.getByText(/^Start pending/).textContent).toContain("Laptop");
    expect(inside.getByText("Keep these notes")).toBeTruthy();
    act(() => {
      publish("online", 2);
    });
    await waitFor(() => expect(inside.queryAllByRole("status")).toHaveLength(0));
    expect(inside.getByText("Laptop")).toBeTruthy();
    expect(inside.queryByText("This computer")).toBeNull();
    expect(connection.drafts.chat.hydrate(identity, null).segments).toHaveLength(1);
  } finally {
    view.unmount();
    await connection.dispose();
  }
});
