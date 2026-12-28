import { describe, expect, mock, test } from "bun:test";
import type {
  AzureDevOpsConnectionState,
  AzureOrganizationConnection,
} from "@openducktor/contracts";
import type { HostConnection } from "@openducktor/frontend-core/connection/host-connection";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import type { HostClient } from "@openducktor/host-client";
import { act, renderHook } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { useAzureOrganizationConnection } from "./use-azure-organization-connection";

type AzureListener = Parameters<HostConnection["subscribeAzureDevOpsConnectionUpdates"]>[0];

const attemptId = "ed07cba2-2d92-45f6-b649-30e4195fd263";
const connectionId = "4b0b1d5a-1c49-4f43-9f7b-5f1d2d4f0c11";
const pending: AzureOrganizationConnection = {
  connectionId,
  organization: "contoso",
  state: {
    status: "pending",
    deviceCode: {
      attemptId,
      verificationUri: "https://microsoft.com/devicelogin",
      userCode: "ABCD-EFGH",
      expiresAt: "2099-01-01T00:00:00.000Z",
    },
  },
};
const connected: AzureOrganizationConnection = {
  ...pending,
  state: { status: "connected", account: "alice@contoso.com" },
};

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

const renderConnection = (client: Partial<HostClient>) => {
  const discard = mock<HostClient["azureOrganizationConnectionDiscard"]>(async () => {});
  const steps: string[] = [];
  const stop = mock(() => {});
  let listener: AzureListener | undefined;
  const connection = createTestClientConnection({
    host: {
      ...createTestHostConnection({
        client: {
          azureOrganizationConnectionDiscard: discard,
          ...client,
          azureOrganizationConnectionOpen: (input) => {
            steps.push("open");
            return client.azureOrganizationConnectionOpen!(input);
          },
        },
      }),
      subscribeAzureDevOpsConnectionUpdates: async (next) => {
        steps.push("subscribe");
        listener = next;
        return stop;
      },
    },
  });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryProvider connection={connection}>{children}</QueryProvider>
  );
  return {
    discard,
    steps,
    stop,
    queryClient: connection.queryClient,
    publish: (attemptId: string, state: AzureDevOpsConnectionState) =>
      listener?.({
        workspaceId: "staged",
        providerId: "azure_devops",
        configurationFingerprint: "staged",
        attemptId,
        state,
      }),
    ...renderHook(() => useAzureOrganizationConnection(), { wrapper }),
  };
};

describe("Azure DevOps organization connection", () => {
  test("follows only the event of its own sign-in and reads the state once", async () => {
    const read = Promise.withResolvers<AzureOrganizationConnection>();
    const get = mock<HostClient["azureOrganizationConnectionGet"]>(() => read.promise);
    const view = renderConnection({
      azureOrganizationConnectionOpen: async () => pending,
      azureOrganizationConnectionGet: get,
    });
    await act(async () => view.result.current.open("contoso", { kind: "sign_in" }));
    await settle();
    expect(view.steps).toEqual(["subscribe", "open"]);
    expect(view.result.current.connection).toEqual(pending);
    view.publish(crypto.randomUUID(), connected.state);
    await settle();
    expect(view.result.current.connection).toEqual(pending);
    view.publish(attemptId, connected.state);
    // The slow read must not bring the pending state back.
    read.resolve(pending);
    await settle();
    expect(view.result.current.connection).toEqual(connected);
    expect(view.stop).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);
  });

  test("reads a sign-in that ended before the open reply, and again after a reconnect", async () => {
    let state = connected;
    const get = mock<HostClient["azureOrganizationConnectionGet"]>(async () => state);
    const view = renderConnection({
      azureOrganizationConnectionOpen: async () => pending,
      azureOrganizationConnectionGet: get,
    });
    await act(async () => view.result.current.open("contoso", { kind: "sign_in" }));
    await settle();
    expect(view.result.current.connection).toEqual(connected);
    state = { ...connected, state: { status: "error", reason: "Signed out." } };
    // The connection recovery invalidates each active host query.
    await act(async () => view.queryClient.invalidateQueries());
    await settle();
    expect(view.result.current.connection).toEqual(state);
    expect(get).toHaveBeenCalledTimes(2);
  });

  test("ends the subscription when the sign-in cannot start", async () => {
    const view = renderConnection({
      azureOrganizationConnectionOpen: async () => {
        throw new Error("Microsoft did not answer.");
      },
    });
    await act(async () => view.result.current.open("contoso", { kind: "sign_in" }));
    expect(view.result.current.error).toBe("Microsoft did not answer.");
    expect(view.stop).toHaveBeenCalledTimes(1);
  });

  test("discards a connection that opens after the search closed", async () => {
    const reply = Promise.withResolvers<AzureOrganizationConnection>();
    const view = renderConnection({ azureOrganizationConnectionOpen: () => reply.promise });
    act(() => void view.result.current.open("contoso", { kind: "sign_in" }));
    await settle();
    view.unmount();
    expect(view.discard).not.toHaveBeenCalled();
    await act(async () => reply.resolve(connected));
    expect(view.discard.mock.calls).toEqual([[{ connectionId }]]);
  });
});
