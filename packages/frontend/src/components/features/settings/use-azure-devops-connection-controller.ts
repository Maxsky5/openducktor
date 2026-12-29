import type { AzureDevOpsConnectionState } from "@openducktor/contracts";
import {
  azureDevOpsConnectionConfigurationFingerprint,
  isAzureDevOpsRepository,
} from "@openducktor/core";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { invalidateGitProviderContexts } from "@openducktor/frontend-core/queries/git-provider-context";
import { settingsSnapshotQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import {
  azureDevOpsHttpConsentCollectionUrl,
  isAzureDevOpsConnectionEventCurrent,
} from "./azure-devops-git-provider-form-model";
import type { GitProviderState } from "./use-repository-git-section-model";
import {
  connectionHost,
  connectionOf,
} from "@openducktor/frontend-core/connection/client-connection";
import type { AzureDevOpsConnectionInput, HostClient } from "@openducktor/host-client";

type UseAzureDevOpsConnectionControllerInput = {
  workspaceId: string;
  selectedRepoPath: string;
  providerState: GitProviderState;
  providerEnabled: boolean;
  configurationFingerprint: string | null;
  connectionInput: AzureDevOpsConnectionInput | null;
};

const disconnectedConnectionState: AzureDevOpsConnectionState = {
  status: "disconnected",
};

const connectionKey = (configurationFingerprint: string | null, targetRunnerId?: string) => [
  "azure-devops-connection",
  configurationFingerprint ?? "missing",
  targetRunnerId ?? null,
];

const useAzureDevOpsConnectionUpdates = ({
  activeAttemptIdRef,
  configurationFingerprint,
  targetRunnerId,
  invalidateProviderContext,
  queryClient,
  setActionError,
  workspaceId,
}: {
  activeAttemptIdRef: RefObject<string | null>;
  configurationFingerprint: string | null;
  targetRunnerId: string | undefined;
  invalidateProviderContext: () => Promise<void>;
  queryClient: QueryClient;
  setActionError: (message: string | null) => void;
  workspaceId: string;
}): boolean => {
  const [updatesReady, setUpdatesReady] = useState(false);
  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;
    setUpdatesReady(false);
    void connectionOf(queryClient)
      .host.subscribeAzureDevOpsConnectionUpdates((event) => {
        if (
          isAzureDevOpsConnectionEventCurrent(event, {
            workspaceId,
            configurationFingerprint,
            attemptId: activeAttemptIdRef.current,
          })
        ) {
          queryClient.setQueryData(
            connectionKey(configurationFingerprint, targetRunnerId),
            event.state,
          );
          if (event.state.status !== "pending") {
            activeAttemptIdRef.current = null;
            void invalidateProviderContext();
          }
        }
      })
      .then((stop) => {
        if (!active) {
          stop();
          return;
        }
        unsubscribe = stop;
        setUpdatesReady(true);
        void queryClient.invalidateQueries({
          queryKey: connectionKey(configurationFingerprint, targetRunnerId),
          exact: true,
        });
      })
      .catch((cause: unknown) => {
        if (active) {
          setActionError(`Azure DevOps connection updates are unavailable: ${errorMessage(cause)}`);
        }
      });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [
    activeAttemptIdRef,
    configurationFingerprint,
    targetRunnerId,
    invalidateProviderContext,
    queryClient,
    setActionError,
    workspaceId,
  ]);
  return updatesReady;
};

type ConnectionActionDependencies = {
  host: HostClient;
  activeAttemptIdRef: RefObject<string | null>;
  canManageConnection: boolean;
  configurationFingerprint: string | null;
  connectionInput: AzureDevOpsConnectionInput | null;
  connectionState: AzureDevOpsConnectionState;
  httpConsentSaved: boolean;
  pat: string;
  runMutation: <Result>(
    operation: () => Promise<Result>,
    onResult?: (result: Result) => void,
  ) => void;
  setConnectionState: (state: AzureDevOpsConnectionState) => void;
  setPat: (pat: string) => void;
  updatesReady: boolean;
};

const createConnectionActions = ({
  host,
  activeAttemptIdRef,
  canManageConnection,
  configurationFingerprint,
  connectionInput,
  connectionState,
  httpConsentSaved,
  pat,
  runMutation,
  setConnectionState,
  setPat,
  updatesReady,
}: ConnectionActionDependencies) => ({
  disconnect() {
    if (!canManageConnection || !connectionInput) return;
    runMutation(
      () => host.workspaceDisconnectAzureDevOps(connectionInput),
      () => {
        activeAttemptIdRef.current = null;
      },
    );
  },
  startSignIn() {
    if (!canManageConnection || !connectionInput || !updatesReady) return;
    runMutation(
      () => host.workspaceStartAzureDevOpsSignIn(connectionInput),
      (deviceCode) => {
        if (configurationFingerprint) activeAttemptIdRef.current = deviceCode.attemptId;
      },
    );
  },
  cancelSignIn() {
    if (!canManageConnection || connectionState.status !== "pending") return;
    runMutation(
      () => host.workspaceCancelAzureDevOpsSignIn(connectionState.deviceCode.attemptId),
      () => {
        activeAttemptIdRef.current = null;
      },
    );
  },
  savePat() {
    if (!canManageConnection || !connectionInput || !httpConsentSaved) return;
    runMutation(
      () => host.workspaceReplaceAzureDevOpsPat({ ...connectionInput, pat }),
      (state) => {
        setConnectionState(state);
        setPat("");
      },
    );
  },
});

export const useAzureDevOpsConnectionController = ({
  workspaceId,
  selectedRepoPath,
  providerState,
  providerEnabled,
  configurationFingerprint,
  connectionInput,
}: UseAzureDevOpsConnectionControllerInput) => {
  const queryClient = useQueryClient();
  const [pat, setPat] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [isMutatingConnection, setIsMutatingConnection] = useState(false);
  const activeAttemptIdRef = useRef<string | null>(null);
  const savedProvider = useQuery(settingsSnapshotQueryOptions()).data?.workspaces[workspaceId]?.git
    .provider;
  const loadedProvider =
    providerState.status === "loaded" ? providerState.context?.config : undefined;
  const persistedProvider = savedProvider ?? loadedProvider;
  const persistedRepository = persistedProvider?.repository;
  const canManageConnection = Boolean(
    providerEnabled &&
    persistedProvider?.id === "azure_devops" &&
    persistedProvider.enabled &&
    persistedRepository &&
    isAzureDevOpsRepository(persistedRepository) &&
    azureDevOpsConnectionConfigurationFingerprint(
      workspaceId,
      selectedRepoPath,
      persistedRepository,
    ) === configurationFingerprint,
  );
  const httpCollectionUrl = connectionInput
    ? azureDevOpsHttpConsentCollectionUrl(connectionInput.repository)
    : null;
  const httpConsentSaved =
    httpCollectionUrl === null ||
    persistedProvider?.settings?.httpConsentCollectionUrl === httpCollectionUrl;
  const targetRunnerId = connectionInput?.targetRunnerId;
  const connectionQuery = useQuery({
    queryKey: connectionKey(configurationFingerprint, targetRunnerId),
    enabled: canManageConnection && connectionInput !== null,
    queryFn: ({ client }) =>
      connectionHost(client).workspaceGetAzureDevOpsConnection(connectionInput!),
    retry: false,
    staleTime: 30_000,
  });
  const connectionReadFailed = connectionQuery.isError;
  const connectionState: AzureDevOpsConnectionState = connectionReadFailed
    ? { status: "error", reason: errorMessage(connectionQuery.error) }
    : (connectionQuery.data ?? disconnectedConnectionState);
  const invalidateProviderContext = useCallback(
    () => invalidateGitProviderContexts(queryClient, { workspaceId }),
    [queryClient, workspaceId],
  );

  const pendingAttemptId =
    connectionState.status === "pending" ? connectionState.deviceCode.attemptId : null;
  useEffect(() => {
    if (pendingAttemptId) activeAttemptIdRef.current = pendingAttemptId;
  }, [pendingAttemptId]);

  const updatesReady = useAzureDevOpsConnectionUpdates({
    activeAttemptIdRef,
    configurationFingerprint,
    targetRunnerId,
    invalidateProviderContext,
    queryClient,
    setActionError,
    workspaceId,
  });

  const runMutation = <Result>(
    operation: () => Promise<Result>,
    onResult?: (result: Result) => void,
  ): void => {
    void (async () => {
      setIsMutatingConnection(true);
      setActionError(null);
      try {
        const result = await operation();
        onResult?.(result);
        // A slow connection read must not keep an old provider failure on the screen.
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: connectionKey(configurationFingerprint, targetRunnerId),
          }),
          invalidateProviderContext(),
        ]);
      } catch (error) {
        setActionError(errorMessage(error));
      } finally {
        setIsMutatingConnection(false);
      }
    })();
  };

  return {
    actionError,
    canManageConnection,
    connectionReadFailed,
    connectionState,
    httpConsentSaved,
    isMutatingConnection,
    pat,
    retryConnectionRead() {
      void connectionQuery.refetch();
    },
    setPat,
    ...createConnectionActions({
      host: connectionHost(queryClient),
      activeAttemptIdRef,
      canManageConnection,
      configurationFingerprint,
      connectionInput,
      connectionState,
      httpConsentSaved,
      pat,
      runMutation,
      setConnectionState: (state) =>
        queryClient.setQueryData(connectionKey(configurationFingerprint, targetRunnerId), state),
      setPat,
      updatesReady,
    }),
    updatesReady,
  };
};
