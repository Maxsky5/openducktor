import "@openducktor/frontend-core/test-support/dom-environment";
import { expect, test } from "bun:test";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { useLocalImageRunner } from "@openducktor/frontend-core/queries/local-image-runner";
import {
  seedTestRunner,
  TEST_RUNNER_ID,
} from "@openducktor/frontend-core/test-support/runner-fixture";
import { createWorkspaceRecordFixture } from "@openducktor/frontend-core/test-support/shared-test-fixtures";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { renderHook } from "@testing-library/react";
import { SessionScreenProvider } from "./session-target";

test("a feedback sheet can read an image on the session runner without a checkout", async () => {
  const connection = createTestClientConnection();
  seedTestRunner(connection.queryClient);
  const view = renderHook(() => useLocalImageRunner(null), {
    wrapper: ({ children }) => (
      <ClientConnectionProvider connection={connection}>
        <SessionScreenProvider
          closing={false}
          target={{
            workspace: createWorkspaceRecordFixture({ checkouts: [] }),
            checkout: null,
            identity: {
              runnerId: TEST_RUNNER_ID,
              externalSessionId: "session-1",
              runtimeKind: "opencode",
              workingDirectory: "/repo",
            },
            sessionKey: "session-1",
            readOnly: true,
            owner: { kind: "none" },
            sessionAssociation: { kind: "unbound" },
            sessionScope: null,
            workOwner: null,
          }}
          interaction={{
            canInteract: false,
            blockedReason: "Read-only session",
            settling: false,
            awaitsReopen: false,
            reasonShown: false,
            runtimeReadiness: {
              state: "ready",
              message: null,
              isLoadingChecks: false,
              refreshChecks: async () => {},
            },
          }}
          focusPendingInput={false}
          startupAttemptId={null}
        >
          {children}
        </SessionScreenProvider>
      </ClientConnectionProvider>
    ),
  });
  try {
    expect(view.result.current).toEqual({ runnerId: TEST_RUNNER_ID, reason: null });
  } finally {
    view.unmount();
    await connection.dispose();
  }
});
