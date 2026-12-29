import "../test-support/dom-environment";
import { expect, test } from "bun:test";
import { runnerQueryKeys, useRunnerSelection } from "../queries/runners";
import { TEST_RUNNER_ID, testTwoRunnerWorkspace } from "../test-support/runner-fixture";
import { createRuntimeHookHarness } from "../test-support/runtime-hook-harness";
import { createWorkspaceRecordFixture } from "../test-support/shared-test-fixtures";
import { createTestClientConnection } from "../test-support/test-client-connection";
import { providerForUrl, useAttachCheckout } from "./checkout-setup";

test.each<[string, ReturnType<typeof providerForUrl>]>([
  [" https://github.com/a/b.git ", "github"],
  ["git@gitlab.com:group/sub/b.git", "gitlab"],
  ["https://dev.azure.com/org/project/_git/b", "azure_devops"],
  ["https://git.example.com/a/b.git", null],
])("names the provider of %s", (url, provider) => {
  expect(providerForUrl(url)).toBe(provider);
});

test("a workspace open on a remote runner stays there after the embedded runner is linked", async () => {
  const { list, remote, checkouts } = testTwoRunnerWorkspace();
  const linked = createWorkspaceRecordFixture({ checkouts });
  const open: typeof linked = { ...linked, checkouts: linked.checkouts.slice(1) };
  const connection = createTestClientConnection({
    client: { workspaceCheckoutAttach: async () => linked },
  });
  connection.queryClient.setQueryData(runnerQueryKeys.list, list);
  const harness = createRuntimeHookHarness(
    (workspace: typeof linked) => ({
      runnerId: useRunnerSelection(workspace).runnerId,
      attach: useAttachCheckout(),
    }),
    open,
    { connection },
  );
  try {
    await harness.mount();
    await harness.run(async ({ attach }) => {
      await attach.mutateAsync({
        workspaceId: open.workspaceId,
        runnerId: TEST_RUNNER_ID,
        source: { kind: "folder", repoPath: "/repo" },
      });
    });
    await harness.update(linked);
    expect(harness.getLatest().runnerId).toBe(remote.runnerId);
  } finally {
    await harness.unmount();
    await connection.dispose();
  }
});
