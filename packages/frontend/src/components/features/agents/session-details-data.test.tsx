import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { gitQueryKeys } from "@openducktor/frontend-core/queries/git";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { notifyManager, useQuery } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { useCachedSessionGitSummary } from "./session-details-data";

const checkout: WorkspaceCheckoutRef = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace-1",
  repoPath: "/repo",
};

function Summary({
  workingDirectory = "/repo",
}: {
  workingDirectory?: string | null;
}): ReactElement {
  const summary = useCachedSessionGitSummary({ checkout, workingDirectory });
  return <span>{summary?.branch ?? "no branch"}</span>;
}

/** A component that adds a Git query to the cache while it renders, as a session tools panel does. */
function GitReader({ repoPath = "/repo" }: { repoPath?: string }): ReactElement {
  useQuery({
    queryKey: gitQueryKeys.currentBranch({ ...checkout, repoPath }),
    queryFn: () => new Promise<never>(() => {}),
    initialData: { name: "main", detached: false },
  });
  return <span>reader</span>;
}

const errors = spyOn(console, "error");

afterEach(() => {
  errors.mockClear();
});

afterAll(() => {
  errors.mockRestore();
});

describe("useCachedSessionGitSummary", () => {
  test("reads a Git query that another component adds while it renders, after that render", async () => {
    // The cache notifies its listeners while the other component renders. A state update then
    // would update this component during the render of another one.
    const connection = createTestClientConnection();
    const tree = (withReader: boolean): ReactElement => (
      <QueryProvider connection={connection}>
        <Summary />
        {withReader ? <GitReader /> : null}
      </QueryProvider>
    );
    const rendered = render(tree(false));

    try {
      await act(async () => {
        rendered.rerender(tree(true));
      });

      const messages = errors.mock.calls.map((call) => String(call[0]));
      expect(messages.filter((message) => message.includes("Cannot update a component"))).toEqual(
        [],
      );
      expect(await rendered.findByText("main")).toBeTruthy();
    } finally {
      rendered.unmount();
      connection.queryClient.clear();
    }
  });

  test("keeps the summary of the new working directory when an old Git notice runs late", async () => {
    // The old subscription receives a notice while the next render adds a query. The batched call
    // of that notice runs after the effect of the new working directory.
    const connection = createTestClientConnection();
    connection.queryClient.setQueryData(gitQueryKeys.currentBranch(checkout), {
      name: "main",
      detached: false,
    });
    const tree = (workingDirectory: string | null, withReader: boolean): ReactElement => (
      <QueryProvider connection={connection}>
        <Summary workingDirectory={workingDirectory} />
        {withReader ? <GitReader repoPath="/other" /> : null}
      </QueryProvider>
    );
    const rendered = render(tree("/repo", false));

    try {
      expect(await rendered.findByText("main")).toBeTruthy();
      await act(async () => {
        rendered.rerender(tree(null, true));
      });
      // The next batch of the cache runs the calls that wait in the queue.
      await act(async () => {
        notifyManager.batch(() => {});
        await Bun.sleep(10);
      });

      expect(rendered.getByText("no branch")).toBeTruthy();
    } finally {
      rendered.unmount();
      connection.queryClient.clear();
    }
  });
});
