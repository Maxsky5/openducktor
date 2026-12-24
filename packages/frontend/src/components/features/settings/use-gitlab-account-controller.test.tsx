import { expect, mock, test } from "bun:test";
import { createHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { repositoryGitProviderContextQueryOptions } from "@openducktor/frontend-core/queries/git-provider-context";
import { QueryObserver } from "@tanstack/react-query";
import { QueryProvider } from "@/test-utils/query-provider";
import { createGitProviderContextFixture } from "@/test-utils/shared-test-fixtures";
import { useGitlabAccountController } from "./use-gitlab-account-controller";

const account = {
  accountId: "4b0b1d5a-1c49-4f43-9f7b-5f1d2d4f0c11",
  instanceUrl: "https://gitlab.example.com",
  userId: 1,
  username: "alice",
  displayName: "Alice",
  authKind: "token" as const,
  tokenExpiresAt: null,
};

test("a replaced token checks the provider of each shown workspace again", async () => {
  const readProviderContext = mock(async () =>
    createGitProviderContextFixture({ available: false }),
  );
  const addToken = mock(async () => account);
  const connection = createTestClientConnection({
    client: {
      gitlabAccountsList: async () => [account],
      gitlabConnectionStatus: () => new Promise(() => {}),
      gitlabAccountAddToken: addToken,
      workspaceGetGitProviderContext: readProviderContext,
    },
  });
  // The Git panel of another repository with the same account shows its provider state.
  const stopProviderView = new QueryObserver(
    connection.queryClient,
    repositoryGitProviderContextQueryOptions({ workspaceId: "other-workspace" }),
  ).subscribe(() => {});
  const harness = createHookHarness(
    useGitlabAccountController,
    {
      draft: {
        instanceUrl: account.instanceUrl,
        projectPath: "group/app",
        accountId: account.accountId,
        remoteName: "origin",
        httpConsentInstanceUrl: null,
      },
      enabled: true,
      fromSavedSettings: true,
      onLink: () => {},
    },
    {
      wrapper: ({ children }) => <QueryProvider connection={connection}>{children}</QueryProvider>,
    },
  );

  try {
    await harness.mount();
    await harness.waitFor(() => readProviderContext.mock.calls.length === 1);
    await harness.run((state) => state.replaceToken());
    await harness.run((state) => state.setToken("new-token"));
    await harness.run((state) => state.addToken());

    await harness.waitFor(() => readProviderContext.mock.calls.length === 2);
    expect(addToken).toHaveBeenCalledWith(
      expect.objectContaining({ token: "new-token", replaceAccountId: account.accountId }),
    );
  } finally {
    stopProviderView();
    await harness.unmount();
    connection.queryClient.clear();
  }
});
