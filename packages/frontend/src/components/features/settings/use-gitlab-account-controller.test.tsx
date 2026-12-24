import { describe, expect, mock, test } from "bun:test";
import { QueryObserver } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type PropsWithChildren } from "react";
import type { HostClient } from "@openducktor/host-client";
import { repositoryGitProviderContextQueryOptions } from "@openducktor/frontend-core/queries/git-provider-context";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { createShellBridgeFixture, withShellPlatform } from "@/test-utils/focused-fixture";
import { QueryProvider } from "@/test-utils/query-provider";
import { createGitProviderContextFixture } from "@/test-utils/shared-test-fixtures";
import { gitlabDraftFromConfig } from "./gitlab-provider-model";
import { useGitlabAccountController } from "./use-gitlab-account-controller";

const account = {
  accountId: "4b0b1d5a-1c49-4f43-9f7b-5f1d2d4f0c11",
  instanceUrl: "https://gitlab.com",
  userId: 1,
  username: "alice",
  displayName: "Alice",
  authKind: "token" as const,
  tokenExpiresAt: null,
};
const unlinkedProject = { ...gitlabDraftFromConfig(undefined), projectPath: "group/app" };

const deviceCode = {
  attemptId: "attempt-1",
  verificationUri: "https://gitlab.com/oauth/device",
  verificationUriComplete: "https://gitlab.com/oauth/device?user_code=FDG0A2Q2",
  userCode: "FDG0A2Q2",
  expiresAt: "2099-01-01T00:00:00.000Z",
  // A real code polls a few seconds later. The test ends before this poll time.
  nextPollAt: new Date(Date.now() + 60_000).toISOString(),
};

const renderController = (
  fromSavedSettings: boolean,
  shellPlatform = createShellBridgeFixture(),
  readProviderContext: HostClient["workspaceGetGitProviderContext"] = async () => null,
) => {
  const onLink = mock((_accountId: string | null, _instanceUrl: string) => undefined);
  const connection = createTestClientConnection({
    client: {
      gitlabAccountsList: async () => [account],
      gitlabSignInStart: async () => deviceCode,
      gitlabAccountAddToken: async () => account,
      workspaceGetGitProviderContext: readProviderContext,
    },
  });
  const wrapper = ({ children }: PropsWithChildren) =>
    withShellPlatform(createElement(QueryProvider, { connection }, children), shellPlatform);
  const { result } = renderHook(
    () =>
      useGitlabAccountController({
        draft: unlinkedProject,
        enabled: true,
        fromSavedSettings,
        onLink,
      }),
    { wrapper },
  );
  return { result, onLink, connection };
};

describe("GitLab account auto-link", () => {
  test("links the sole account of a new draft that opens without a link", async () => {
    const { result, onLink } = renderController(false);
    result.current.afterDraftChange(unlinkedProject);
    await waitFor(() =>
      expect(onLink).toHaveBeenCalledWith(account.accountId, "https://gitlab.com"),
    );
  });

  test("keeps a saved Disconnect: a saved project without a link does not auto-link", async () => {
    const { result, onLink } = renderController(true);
    result.current.afterDraftChange(unlinkedProject);
    await waitFor(() => expect(result.current.accounts).toEqual([account]));
    expect(onLink).not.toHaveBeenCalled();
  });
});

describe("GitLab browser sign-in", () => {
  test("opens the sign-in page with the one-time code when sign-in starts", async () => {
    const openExternalUrl = mock(async (_url: string) => {});
    const { result } = renderController(
      false,
      createShellBridgeFixture({ bridge: { openExternalUrl } }),
    );

    await act(async () => {
      result.current.startSignIn();
    });

    await waitFor(() =>
      expect(openExternalUrl).toHaveBeenCalledWith(deviceCode.verificationUriComplete),
    );
    expect(result.current.deviceCode).toEqual(deviceCode);
  });
});

test("a new token replaces a provider read that started with the old token", async () => {
  const oldRead = Promise.withResolvers<ReturnType<typeof createGitProviderContextFixture>>();
  const available = createGitProviderContextFixture();
  const readProviderContext = mock<HostClient["workspaceGetGitProviderContext"]>(
    async () => available,
  ).mockImplementationOnce(() => oldRead.promise);
  const { result, connection } = renderController(true, undefined, readProviderContext);
  // The Git panel of another repository with the same account shows its provider state.
  const provider = new QueryObserver(
    connection.queryClient,
    repositoryGitProviderContextQueryOptions({ workspaceId: "other-workspace" }),
  );
  const stopProviderView = provider.subscribe(() => {});
  try {
    await waitFor(() => expect(readProviderContext).toHaveBeenCalledTimes(1));
    act(() => result.current.setToken("new-token"));
    await act(async () => result.current.addToken());
    await waitFor(() => expect(readProviderContext).toHaveBeenCalledTimes(2));

    await act(async () => oldRead.resolve(createGitProviderContextFixture({ available: false })));
    await waitFor(() => expect(provider.getCurrentResult().data).toEqual(available));
  } finally {
    stopProviderView();
  }
});
