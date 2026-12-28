import type {
  AzureOrganizationConnection,
  AzureOrganizationConnectionOpen,
} from "@openducktor/contracts";
import { useHostConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  azureOrganizationConnectionKey,
  azureOrganizationConnectionQueryOptions,
} from "@openducktor/frontend-core/queries/azure-organization";
import { cloneRepositoriesQueryKey } from "@openducktor/frontend-core/workspaces/checkout-setup";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, useState } from "react";

type ConnectionTarget = Pick<AzureOrganizationConnectionOpen, "organization" | "source">;

/**
 * Owns the temporary Azure DevOps connection of one repository search. A new workspace takes it
 * over after its clone. Every other end discards it.
 */
export function useAzureOrganizationConnection() {
  const host = useHostConnection();
  const { client } = host;
  const queryClient = useQueryClient();
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = useQuery(azureOrganizationConnectionQueryOptions(connectionId));
  const owned = useRef<string | null>(null);
  const mounted = useRef(true);
  /** The sign-in that waits for its event, and the end of its subscription. */
  const signIn = useRef<{ pending: AzureOrganizationConnection | null; stop: () => void } | null>(
    null,
  );
  const stopSignIn = () => {
    signIn.current?.stop();
    signIn.current = null;
  };

  /** Subscribes before the sign-in starts, so its event cannot arrive unheard. */
  const listenForSignIn = async () => {
    const stop = await host.subscribeAzureDevOpsConnectionUpdates(({ attemptId, state }) => {
      const pending = signIn.current?.pending;
      if (
        pending?.state.status !== "pending" ||
        pending.state.deviceCode.attemptId !== attemptId ||
        state.status === "pending"
      )
        return;
      stopSignIn();
      const queryKey = azureOrganizationConnectionKey(pending.connectionId);
      // The read after the open can still carry the pending state.
      void queryClient.cancelQueries({ queryKey }).then(() => {
        if (owned.current === pending.connectionId)
          queryClient.setQueryData(queryKey, { ...pending, state });
      });
    });
    signIn.current = { pending: null, stop };
  };

  /** Drops the connection and its repository list before the host answers. */
  const discard = async () => {
    stopSignIn();
    const id = owned.current;
    owned.current = null;
    setConnectionId(null);
    if (!id) return;
    queryClient.removeQueries({ queryKey: azureOrganizationConnectionKey(id) });
    queryClient.removeQueries({
      queryKey: [cloneRepositoriesQueryKey, { provider: "azure_devops", connectionId: id }],
    });
    await client.azureOrganizationConnectionDiscard({ connectionId: id });
  };
  const discardOnUnmount = useEffectEvent(discard);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void discardOnUnmount().catch((cause) =>
        console.error("Azure DevOps connection cleanup failed", errorMessage(cause)),
      );
    };
  }, []);

  const connect = async ({ organization, source }: ConnectionTarget) => {
    if (source.kind === "sign_in") await listenForSignIn();
    if (!mounted.current) return stopSignIn();
    let next: AzureOrganizationConnection;
    try {
      next = await client.azureOrganizationConnectionOpen({
        organization,
        approved: true,
        source,
      });
    } catch (cause) {
      stopSignIn();
      throw cause;
    }
    owned.current = next.connectionId;
    if (!mounted.current) return discard();
    const queryKey = azureOrganizationConnectionKey(next.connectionId);
    queryClient.setQueryData(queryKey, next);
    if (next.state.status === "pending") {
      if (signIn.current) signIn.current.pending = next;
      // One read covers an event that arrived before the open reply.
      await queryClient.invalidateQueries({ queryKey, refetchType: "none" });
    } else stopSignIn();
    setConnectionId(next.connectionId);
  };

  /** Discards the current connection, then opens the target if there is one. */
  const change = async (target: ConnectionTarget | null) => {
    if (opening) return;
    setOpening(true);
    setError(null);
    try {
      await discard();
      if (target) await connect(target);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setOpening(false);
    }
  };

  return {
    connection: status.data ?? null,
    opening,
    error: error ?? (status.error ? errorMessage(status.error) : null),
    /** Call it only from the action with which the user allows the search and the reuse. */
    open: (organization: ConnectionTarget["organization"], source: ConnectionTarget["source"]) =>
      change({ organization, source }),
    discard: () => change(null),
    /** The new workspace takes the connection over. A failed clone gives it back. */
    handOver: async (clone: (id: string | undefined) => Promise<void>) => {
      stopSignIn();
      const id = owned.current;
      owned.current = null;
      try {
        await clone(id ?? undefined);
      } catch (cause) {
        owned.current = id;
        if (!mounted.current) await discard();
        throw cause;
      }
    },
  };
}

export type AzureOrganizationConnectionController = ReturnType<
  typeof useAzureOrganizationConnection
>;
