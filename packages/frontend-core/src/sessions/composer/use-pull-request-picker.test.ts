import "../../test-support/dom-environment";
import { describe, expect, jest, mock, test } from "bun:test";
import type {
  PullRequestsSearchInput,
  PullRequestsSearchResult,
  RepositoryGitProviderContext,
} from "@openducktor/contracts";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type PropsWithChildren } from "react";
import type { ClientConnection } from "../../connection/client-connection";
import { ClientConnectionProvider } from "../../connection/client-connection-react";
import { createGitProviderContextFixture } from "../../test-support/shared-test-fixtures";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../../test-support/test-client-connection";
import { setupTestingLibraryFakeTimers } from "../../test-support/testing-library-fake-timers";
import { workspaceRefFixture } from "../../test-support/workspace-ref-fixture";
import { pullRequestPickerNoticeText } from "./pull-request-picker";
import { usePullRequestPicker } from "./use-pull-request-picker";

setupTestingLibraryFakeTimers();

const SOURCE = { workspace: workspaceRefFixture("/pull-request-picker/repo"), taskId: "task-1" };
const ITEM = {
  number: 42,
  title: "Fix login",
  url: "https://github.com/example/repo/pull/42",
  state: "open" as const,
};

type Search = (
  input: PullRequestsSearchInput,
  signal?: AbortSignal,
) => Promise<PullRequestsSearchResult>;

const connectionWith = ({
  provider = createGitProviderContextFixture(),
  search = async () => ({ items: [ITEM], recentOnly: false }),
  hasCapability,
}: {
  provider?: RepositoryGitProviderContext;
  search?: Search;
  hasCapability?: (capability: string) => boolean;
}): ClientConnection => {
  const client = {
    workspaceGetGitProviderContext: async () => provider,
    repoPullRequestsSearch: search,
  };
  return createTestClientConnection({
    host: createTestHostConnection(hasCapability ? { client, hasCapability } : { client }),
  });
};

const renderPicker = (connection: ClientConnection, query: string | null) =>
  renderHook(({ value }) => usePullRequestPicker(SOURCE, value), {
    initialProps: { value: query },
    wrapper: ({ children }: PropsWithChildren) =>
      createElement(ClientConnectionProvider, { connection }, children),
  });

describe("usePullRequestPicker", () => {
  test("lists the newest pull requests with the linked task for an empty query", async () => {
    const search = mock<Search>(async () => ({ items: [ITEM], recentOnly: false }));
    const view = renderPicker(connectionWith({ search }), "");
    await waitFor(() => expect(view.result.current?.kind).toBe("results"));
    expect(view.result.current).toEqual({ kind: "results", items: [ITEM], recentOnly: false });
    expect(search.mock.calls[0]?.[0]).toEqual({
      ...SOURCE.workspace,
      query: { kind: "recent", taskId: "task-1" },
    });
    view.unmount();
  });

  test("finds a number and names the repository when no pull request has it", async () => {
    const search = mock<Search>(async () => ({ items: [], recentOnly: false }));
    const view = renderPicker(connectionWith({ search }), "7");
    await waitFor(() => expect(view.result.current?.kind).toBe("no_match"));
    expect(pullRequestPickerNoticeText(view.result.current!)).toBe(
      "No pull request #7 in example/repo",
    );
    expect(search.mock.calls[0]?.[0]).toEqual({
      ...SOURCE.workspace,
      query: { kind: "number", number: 7 },
    });
    view.unmount();
  });

  test("finds no pull request for a number that no pull request can have, without a search", async () => {
    const search = mock<Search>(async () => ({ items: [], recentOnly: false }));
    const view = renderPicker(connectionWith({ search }), "3000000000");
    await waitFor(() => expect(view.result.current?.kind).toBe("no_match"));
    expect(pullRequestPickerNoticeText(view.result.current!)).toBe(
      "No pull request #3000000000 in example/repo",
    );
    expect(search).not.toHaveBeenCalled();
    view.unmount();
  });

  test("tells that an empty title search covered only recent pull requests", async () => {
    const view = renderPicker(
      connectionWith({ search: async () => ({ items: [], recentOnly: true }) }),
      "login",
    );
    await waitFor(() => expect(view.result.current?.kind).toBe("no_match"));
    expect(pullRequestPickerNoticeText(view.result.current!)).toBe(
      "No matching pull requests. The search covers recent pull requests only.",
    );
    view.unmount();
  });

  test("never shows rows of an older query", async () => {
    const first = Promise.withResolvers<PullRequestsSearchResult>();
    const search = mock<Search>(async (input) =>
      input.query.kind === "title" && input.query.text === "lo"
        ? first.promise
        : { items: [], recentOnly: false },
    );
    const view = renderPicker(connectionWith({ search }), "lo");
    await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    view.rerender({ value: "log" });
    await act(async () => first.resolve({ items: [ITEM], recentOnly: false }));
    expect(view.result.current?.kind).not.toBe("results");
    await waitFor(() => expect(view.result.current?.kind).toBe("no_match"));
    expect(pullRequestPickerNoticeText(view.result.current!)).toBe("No matching pull requests");
    view.unmount();
  });

  test("shows a loading row only after a delay", async () => {
    const pending = Promise.withResolvers<PullRequestsSearchResult>();
    const view = renderPicker(connectionWith({ search: () => pending.promise }), "");
    await act(async () => jest.advanceTimersByTime(200));
    expect(view.result.current?.kind).toBe("pending");
    await act(async () => jest.advanceTimersByTime(400));
    expect(view.result.current?.kind).toBe("loading");
    await act(async () => pending.resolve({ items: [ITEM], recentOnly: false }));
    await waitFor(() => expect(view.result.current?.kind).toBe("results"));
    view.unmount();
  });

  test.each([
    [null, "setup_required"],
    [createGitProviderContextFixture({ enabled: false }), "setup_required"],
    [createGitProviderContextFixture({ supportsPullRequests: false }), "setup_required"],
    [createGitProviderContextFixture({ available: false }), "provider_unavailable"],
  ] as const)("does not search without a usable provider: %#", async (provider, kind) => {
    const search = mock<Search>(async () => ({ items: [ITEM], recentOnly: false }));
    const view = renderPicker(connectionWith({ provider, search }), "");
    await waitFor(() => expect(view.result.current?.kind).toBe(kind));
    if (kind === "provider_unavailable") {
      expect(pullRequestPickerNoticeText(view.result.current!)).toBe("Sign in to GitHub CLI.");
    }
    expect(search).not.toHaveBeenCalled();
    view.unmount();
  });

  test("shows a provider read failure and reads the same query again on retry", async () => {
    let fail = true;
    const search = mock<Search>(async () => {
      if (fail) throw new Error("API rate limit exceeded.");
      return { items: [ITEM], recentOnly: false };
    });
    const view = renderPicker(connectionWith({ search }), "login");
    await waitFor(() => expect(view.result.current?.kind).toBe("read_failed"));
    const failed = view.result.current;
    if (failed?.kind !== "read_failed") throw new Error("Expected a read failure.");
    expect(failed.message).toBe("Could not search pull requests. API rate limit exceeded.");
    fail = false;
    await act(async () => failed.retry());
    await waitFor(() => expect(view.result.current?.kind).toBe("results"));
    expect(search.mock.calls.map(([input]) => input.query)).toEqual([
      { kind: "title", text: "login" },
      { kind: "title", text: "login" },
    ]);
    view.unmount();
  });

  test("asks for a host update when the host cannot search pull requests", () => {
    const search = mock<Search>(async () => ({ items: [ITEM], recentOnly: false }));
    const view = renderPicker(connectionWith({ search, hasCapability: () => false }), "");
    expect(view.result.current).toEqual({ kind: "host_outdated" });
    expect(search).not.toHaveBeenCalled();
    view.unmount();
  });

  test("is inactive without a query", () => {
    const view = renderPicker(connectionWith({}), null);
    expect(view.result.current).toBe(null);
    view.unmount();
  });
});
