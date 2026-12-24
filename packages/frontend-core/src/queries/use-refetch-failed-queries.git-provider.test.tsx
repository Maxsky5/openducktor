import "../test-support/dom-environment";
import { afterEach, expect, test } from "bun:test";
import type { RepositoryGitProviderContext } from "@openducktor/contracts";
import { QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { createAppVisibilityFake } from "../test-support/app-visibility-fake";
import { createGitProviderContextFixture } from "../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../test-support/test-client-connection";
import { waitForExpectation } from "../test-support/wait-for-expectation";
import {
  repositoryGitProviderContextQueryKeys,
  repositoryGitProviderContextQueryOptions,
} from "./git-provider-context";
import { useRefetchFailedQueries } from "./use-refetch-failed-queries";

const scope = { workspaceId: "workspace-1" };
const queryKey = repositoryGitProviderContextQueryKeys.repo(scope);

/** Shows one provider context. Each read takes the next result, and the last result repeats. */
const renderWithReads = async (results: readonly (RepositoryGitProviderContext | Error)[]) => {
  const counter = { reads: 0 };
  const { queryClient } = createTestClientConnection({
    client: {
      workspaceGetGitProviderContext: async () => {
        const result = results[Math.min(counter.reads, results.length - 1)];
        counter.reads += 1;
        if (result instanceof Error) throw result;
        return result ?? null;
      },
    },
  });
  const observer = new QueryObserver(queryClient, {
    ...repositoryGitProviderContextQueryOptions(scope, () => () => {}),
    retry: false,
  });
  const stop = observer.subscribe(() => {});
  const settle = () =>
    waitForExpectation(() => {
      expect(queryClient.getQueryState(queryKey)?.status).not.toBe("pending");
      expect(queryClient.getQueryState(queryKey)?.fetchStatus).toBe("idle");
    });
  await settle();
  const visibility = createAppVisibilityFake();
  renderHook(() => useRefetchFailedQueries(visibility, undefined), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
  return { counter, visibility, settle, stop, read: () => queryClient.getQueryData(queryKey) };
};

afterEach(cleanup);

const healthy = createGitProviderContextFixture();

test.each([
  ["an unavailable provider", createGitProviderContextFixture({ available: false })],
  ["a failed provider read", new Error("connection failed")],
])("a return to the app checks %s once and shows its recovery", async (_name, first) => {
  const { counter, visibility, settle, stop, read } = await renderWithReads([first, healthy]);

  act(() => {
    visibility.setHidden(false);
    visibility.setHidden(false);
  });
  await settle();

  expect(counter.reads).toBe(2);
  expect(read()).toEqual(healthy);
  stop();
});

test.each([
  ["an available provider", healthy, false],
  [
    "a disabled provider",
    createGitProviderContextFixture({ available: false, enabled: false }),
    false,
  ],
  ["an app that becomes hidden", createGitProviderContextFixture({ available: false }), true],
])("does not read for %s", async (_name, context, hidden) => {
  const { counter, visibility, settle, stop } = await renderWithReads([context]);

  act(() => visibility.setHidden(hidden));
  await settle();

  expect(counter.reads).toBe(1);
  stop();
});
