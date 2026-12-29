import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { workspaceRefFixture } from "@openducktor/frontend-core/test-support/workspace-ref-fixture";
import { describe, expect, mock, test } from "bun:test";
import type { PropsWithChildren } from "react";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { platformQueryOptions } from "@openducktor/frontend-core/queries/system";
import { repoTaskDataQueryOptions } from "@openducktor/frontend-core/queries/tasks";
import { createHookHarness } from "@openducktor/frontend-core/test-support/react-hook-harness";
import { createSettingsSnapshotFixture } from "@/test-utils/shared-test-fixtures";
import { useOnboardingWorkspaceCompletion } from "./use-onboarding-workspace-completion";

describe("useOnboardingWorkspaceCompletion", () => {
  test("prepares destination reads after workspace creation completes", async () => {
    const settingsSnapshot = createSettingsSnapshotFixture();
    const onComplete = mock(() => {});
    const connection = createTestClientConnection();
    const queryClient = connection.queryClient;
    queryClient.setQueryData(repoTaskDataQueryOptions(workspaceRefFixture()).queryKey, {
      tasks: [],
    });
    queryClient.setQueryData(platformQueryOptions(TEST_RUNNER_ID).queryKey, "darwin");
    const wrapper = ({ children }: PropsWithChildren): React.ReactElement => (
      <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
    );
    const harness = createHookHarness(
      () => useOnboardingWorkspaceCompletion({ settingsSnapshot, onComplete }),
      {},
      { wrapper },
    );

    try {
      await harness.mount();
      await harness.run((completion) => completion.completeWorkspace(workspaceRefFixture()));

      expect(onComplete).toHaveBeenCalledTimes(1);
    } finally {
      await harness.unmount();
    }
  });
});
