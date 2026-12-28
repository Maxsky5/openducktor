import { expect, mock, test } from "bun:test";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createTestClientConnection } from "@openducktor/frontend-core/test-support/test-client-connection";
import { testRunnersList } from "@openducktor/frontend-core/test-support/runner-fixture";
import { runnerQueryKeys } from "@openducktor/frontend-core/queries/runners";
import type {
  RemoteAccessBridge,
  RemoteAccessState,
  RunnerForgetPreview,
} from "@openducktor/contracts";
import { HostConnectionProvider } from "@/components/layout/host-connection";
import { RemoteAccessProvider } from "@/state/remote-access-provider";
import type { HostTarget } from "@/lib/host-location";
import type { PropsWithChildren } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { SettingsRunnersSection } from "./settings-runners-section";

const off: RemoteAccessState = {
  status: "disabled",
  configuration: null,
  pairing: null,
  clients: [],
  connectedClients: 0,
};
const enable = mock<RemoteAccessBridge["enable"]>(async (input) => ({
  ...off,
  status: "available",
  configuration: { ...input, publicEndpoint: "http://192.168.1.9:14328" },
}));
const bridge: RemoteAccessBridge = {
  readState: async () => off,
  readNetworks: async () => [{ name: "en0", address: "192.168.1.9" }],
  enable,
  disable: async () => off,
  revokeClient: async () => off,
  startPairing: async () => off,
  stopPairing: async () => off,
  subscribeState: async () => () => {},
};
function Host({ target, children }: PropsWithChildren<{ target: HostTarget }>) {
  return (
    <RemoteAccessProvider bridge={bridge}>
      <HostConnectionProvider
        selection={{
          target,
          localHost: "web",
          confirm: async (endpoint) => endpoint,
          select: async () => {},
          disconnect: async () => {},
        }}
        connection={undefined}
      >
        {children}
      </HostConnectionProvider>
    </RemoteAccessProvider>
  );
}

test("asks to enable local Remote control before creating a token", async () => {
  const runnerTokenCreate = mock(async () => {
    throw new Error("Cannot issue a token.");
  });
  const connection = createTestClientConnection({
    client: {
      runnersList: async () => testRunnersList(),
      runnerTokenList: async () => [],
      runnerTokenCreate,
    },
  });
  const view = render(
    <QueryProvider connection={connection}>
      <Host target={{ kind: "local" }}>
        <SettingsRunnersSection />
      </Host>
    </QueryProvider>,
  );
  try {
    await screen.findByText("This computer");
    fireEvent.click(screen.getByRole("button", { name: "Connect runner" }));
    fireEvent.click(await screen.findByRole("radio", { name: /192\.168\.1\.9/ }));
    expect(enable).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Enable Remote control" }));
    await screen.findByText("Cannot issue a token.");
    expect(enable).toHaveBeenCalledWith(expect.objectContaining({ listenHost: "192.168.1.9" }));
    expect(runnerTokenCreate).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    await connection.dispose();
  }
});

test("keeps a failed runner rename editable and drops the draft on cancel", async () => {
  const list = testRunnersList();
  const runner = list.runners[0]!;
  const runnerRename = mock(async () => {
    throw new Error("Cannot rename this runner.");
  });
  const connection = createTestClientConnection({
    client: { runnersList: async () => list, runnerTokenList: async () => [], runnerRename },
  });
  const view = render(
    <QueryProvider connection={connection}>
      <SettingsRunnersSection />
    </QueryProvider>,
  );
  const openRename = async () => {
    const menu = await screen.findByRole("button", { name: `Manage ${runner.displayName}` });
    fireEvent.keyDown(menu, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    return within(screen.getByRole("dialog", { name: "Rename runner" }));
  };
  try {
    const form = await openRename();
    const name = form.getByLabelText("Runner name");
    const save = form.getByRole("button", { name: "Save name" });
    expect(save).toHaveProperty("disabled", true);
    fireEvent.change(name, { target: { value: "  Workshop  " } });
    fireEvent.click(save);
    await form.findByText("Cannot rename this runner.");
    expect(runnerRename).toHaveBeenCalledWith(runner.runnerId, "Workshop");
    expect(name).toHaveProperty("value", "  Workshop  ");
    fireEvent.click(form.getByRole("button", { name: "Cancel" }));
    const reopened = await openRename();
    expect(reopened.getByLabelText("Runner name")).toHaveProperty("value", runner.displayName);
    expect(reopened.queryByRole("alert")).toBeNull();
  } finally {
    view.unmount();
    await connection.dispose();
  }
});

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
      runnerTokenList: async () =>
        runnerTokenCreate.mock.calls.length
          ? [{ tokenId: token.tokenId, targetRunnerId: revoked, expiresAtMs: token.expiresAtMs }]
          : [],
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
    fireEvent.keyDown(await screen.findByRole("button", { name: "Manage Build" }), {
      key: "Enter",
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Revoke access" }));
    expect(screen.getByText(/session history will be unavailable/)).toBeDefined();
    expect(
      screen.getByText(/A connected runner stops with its agents and terminals/),
    ).toBeDefined();
    expect(runnerRevoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Revoke runner" }));
    await waitFor(() => expect(runnerRevoke).toHaveBeenCalledWith(runnerId));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Revoke runner" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    expect(await screen.findByDisplayValue(token.token)).toBeDefined();
    expect(runnerTokenCreate).toHaveBeenCalledWith(revoked);
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/--server/).textContent).toContain(token.serverUrl);
    fireEvent.click(dialog.getByText("Close", { selector: "button" }));
    await waitFor(() => expect(screen.queryByDisplayValue(token.token)).toBeNull());
    expect(JSON.stringify(connection.queryClient.getQueriesData({}))).not.toContain(token.token);
  } finally {
    view.unmount();
    await connection.dispose();
  }
});

test("forgets only a revoked runner, after a confirmation that counts its work", async () => {
  const list = testRunnersList();
  const machine = { ...list.runners[0]!, kind: "remote" as const, instanceId: null };
  const lost = crypto.randomUUID();
  list.runners.push(
    { ...machine, runnerId: crypto.randomUUID(), displayName: "Away", status: "offline" },
    { ...machine, runnerId: lost, displayName: "Lost", status: "revoked" },
  );
  const counted = Promise.withResolvers<RunnerForgetPreview>();
  const runnerForgetPreview = mock(() => counted.promise);
  const failure = Promise.withResolvers<undefined>();
  const runnerForget = mock(() => failure.promise);
  const connection = createTestClientConnection({
    client: {
      runnersList: async () => list,
      runnerTokenList: async () => [],
      runnerForgetPreview,
      runnerForget,
    },
  });
  const view = render(
    <QueryProvider connection={connection}>
      <SettingsRunnersSection />
    </QueryProvider>,
  );
  try {
    await screen.findByText("Lost");
    // One button: the online, embedded and offline runners do not offer the action.
    fireEvent.click(screen.getByRole("button", { name: "Forget runner" }));
    const dialog = within(screen.getByRole("dialog", { name: "Forget Lost?" }));
    const submit = dialog.getByRole("button", { name: "Forget runner" });
    expect(submit).toHaveProperty("disabled", true);
    expect(dialog.getByText(/you cannot undo it/)).toBeDefined();
    counted.resolve({ workspaces: 2, tasks: 1, sessions: 5 });
    await dialog.findByText("This affects 2 workspaces, 1 task and 5 saved sessions.");
    expect(runnerForget).not.toHaveBeenCalled();

    fireEvent.click(submit);
    failure.reject(new Error("The server could not forget this runner."));
    await dialog.findByText("The server could not forget this runner.");
    expect(runnerForget).toHaveBeenCalledWith(lost);

    runnerForget.mockImplementation(async () => {
      // The list event can come before the reply. The dialog then outlives the row.
      connection.queryClient.setQueryData(runnerQueryKeys.list, {
        ...list,
        revision: list.revision + 1,
        runners: list.runners.slice(0, 2),
      });
      return undefined;
    });
    fireEvent.click(dialog.getByRole("button", { name: "Forget runner" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText("Lost")).toBeNull();
    expect(screen.queryByRole("button", { name: "Forget runner" })).toBeNull();
  } finally {
    view.unmount();
    await connection.dispose();
  }
});

test("tells that an offline runner can reconnect by itself before it shows the command", async () => {
  const list = testRunnersList();
  list.runners[0] = {
    ...list.runners[0]!,
    kind: "remote",
    displayName: "Studio",
    status: "offline",
    instanceId: null,
  };
  const connection = createTestClientConnection({
    client: { runnersList: async () => list, runnerTokenList: async () => [] },
  });
  const view = render(
    <QueryProvider connection={connection}>
      <SettingsRunnersSection />
    </QueryProvider>,
  );
  try {
    fireEvent.click(await screen.findByRole("button", { name: "Reconnect" }));
    const guide = within(await screen.findByRole("dialog", { name: "Reconnect runner" }));
    expect(guide.getByText(/still runs, it reconnects by itself/)).toBeDefined();
    expect(guide.getByText(/If it stopped, run this command/)).toBeDefined();
    expect(guide.getByText("npx @openducktor/web runner")).toBeDefined();
  } finally {
    view.unmount();
    await connection.dispose();
  }
});

test("connects with a hidden token and opens the connected computer for repository setup", async () => {
  const list = testRunnersList();
  const runnerId = crypto.randomUUID();
  const token = {
    tokenId: crypto.randomUUID(),
    token: "t".repeat(43),
    expiresAtMs: Date.now() + 900000,
    serverUrl: "http://runner.example",
  };
  const runnerTokenCreate = mock(async () => token);
  const onSelect = mock(() => {});
  const connection = createTestClientConnection({
    client: {
      runnersList: async () => list,
      runnerTokenCreate,
      runnerTokenList: async () =>
        runnerTokenCreate.mock.calls.length
          ? [{ tokenId: token.tokenId, targetRunnerId: null, expiresAtMs: token.expiresAtMs }]
          : [],
    },
  });
  const view = render(
    <QueryProvider connection={connection}>
      <Host target={{ kind: "remote", endpoint: token.serverUrl }}>
        <SettingsRunnersSection
          next={{ label: "Set up repositories", disabled: false, onSelect }}
        />
      </Host>
    </QueryProvider>,
  );
  try {
    await screen.findByText("This computer");
    fireEvent.click(screen.getByRole("button", { name: "Connect runner" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText(/HTTP exposes credentials/)).toBeDefined();
    expect(
      dialog.getByText("npx @openducktor/web runner --server 'http://runner.example' --allow-http"),
    ).toBeDefined();
    fireEvent.click(dialog.getByRole("radio", { name: "Installed CLI" }));
    expect(
      dialog.getByText("openducktor runner --server 'http://runner.example' --allow-http"),
    ).toBeDefined();
    expect(dialog.getByDisplayValue(token.token)).toHaveProperty("type", "password");
    expect(JSON.stringify(connection.queryClient.getQueriesData({}))).not.toContain(token.token);
    const machine = { ...list.runners[0]!, kind: "remote", displayName: "Build", runnerId };
    connection.queryClient.setQueryData(runnerQueryKeys.list, {
      ...list,
      revision: list.revision + 1,
      runners: [...list.runners, { ...machine, status: "offline", instanceId: null }],
    });
    expect(dialog.queryByText("Runner connected")).toBeNull();
    connection.queryClient.setQueryData(runnerQueryKeys.tokens, []);
    await dialog.findByText("Runner registered", {}, { timeout: 420 });
    expect(dialog.queryByDisplayValue(token.token)).toBeNull();
    expect(dialog.queryByRole("button", { name: "Set up repositories" })).toBeNull();
    connection.queryClient.setQueryData(runnerQueryKeys.list, {
      ...list,
      revision: list.revision + 2,
      runners: [...list.runners, machine],
    });
    await dialog.findByText("Runner connected");
    expect(dialog.queryByDisplayValue(token.token)).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "Set up repositories" }));
    expect(onSelect).toHaveBeenCalledWith(runnerId);
  } finally {
    view.unmount();
    await connection.dispose();
  }
});
