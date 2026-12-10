import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { gitQueryKeys } from "@openducktor/frontend-core/queries/git";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { useQuery } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { useCachedSessionGitSummary } from "./session-details-data";

function Summary(): ReactElement {
  const summary = useCachedSessionGitSummary({ repoPath: "/repo", workingDirectory: "/repo" });
  return <span>{summary?.branch ?? "no branch"}</span>;
}

/** A component that adds a Git query to the cache while it renders, as a session tools panel does. */
function GitReader(): ReactElement {
  useQuery({
    queryKey: gitQueryKeys.currentBranch("/repo"),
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
});
