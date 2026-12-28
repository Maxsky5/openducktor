import { expect, mock, test } from "bun:test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { testRunnersList } from "@openducktor/frontend-core/test-support/runner-fixture";
import { QueryProvider } from "@/test-utils/query-provider";
import { SettingsRunnersSection } from "./settings-runners-section";

test("confirms remote revocation, then issues a secret once only for the revoked ID", async () => {
  const list = testRunnersList();
  const runnerId = crypto.randomUUID();
  const revoked = crypto.randomUUID();
  list.runners.push({ ...list.runners[0]!, runnerId, kind: "remote", displayName: "Build" });
  list.runners.push({
    ...list.runners[1]!,
    runnerId: revoked,
    status: "revoked",
    instanceId: null,
    displayName: "Previous",
  });
  const token = {
    tokenId: crypto.randomUUID(),
    token: "x".repeat(43),
    expiresAtMs: Date.now() + 900000,
    serverUrl: "https://runner.example",
  };
  const runnerTokenCreate = mock(async () => token);
  const runnerRevoke = mock(async () => undefined);
  const connection = createTestClientConnection({
    client: {
      runnersList: async () => list,
      runnerTokenList: async () => [],
      runnerTokenCreate,
      runnerRevoke,
    },
  });
  const view = render(
    <QueryProvider connection={connection}>
      <SettingsRunnersSection />
    </QueryProvider>,
  );
  try {
    fireEvent.click(await screen.findByRole("button", { name: "Revoke access" }));
    expect(screen.getByText(/session history will be unavailable/)).toBeDefined();
    expect(runnerRevoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Revoke runner" }));
    await waitFor(() => expect(runnerRevoke).toHaveBeenCalledWith(runnerId));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Revoke runner" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Create recovery token" }));
    expect(await screen.findByDisplayValue(token.token)).toBeDefined();
    expect(runnerTokenCreate).toHaveBeenCalledWith(revoked);
    expect(screen.getByText(token.serverUrl)).toBeDefined();
    expect(screen.getByText(token.tokenId)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByDisplayValue(token.token)).toBeNull());
    expect(JSON.stringify(connection.queryClient.getQueriesData({}))).not.toContain(token.token);
  } finally {
    view.unmount();
    await connection.dispose();
  }
});
