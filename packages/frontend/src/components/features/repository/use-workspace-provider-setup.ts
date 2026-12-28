import { checkCloneDestination } from "@openducktor/frontend-core/workspaces/checkout-setup";
import type {
  AzureDevOpsConnectionState,
  WorkspaceProviderSetupSession,
  WorkspaceProviderSetupDetection,
  WorkspaceProviderSetupCommit,
  WorkspaceProviderSetupProgress,
  WorkspaceProviderSetupStatus,
  CloneRepository,
  GitlabAccount,
} from "@openducktor/contracts";
import { azureDevOpsConnectionConfigurationFingerprint } from "@openducktor/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  setupDetectionOptions,
  setupStatusOptions,
  setupStatusObserverOptions,
  setupAreasOptions,
  setupProgressOptions,
  setupTargetBranchesOptions,
  workspaceProviderSetupKeys,
} from "@openducktor/frontend-core/queries/workspace-provider-setup";
import type { CloneRepositoryFinder } from "./use-clone-repository";
import {
  detectedWorkspaceProviderDraft,
  emptyWorkspaceProviderDraft,
  parseWorkspaceProviderDraft,
  httpConsentUrl,
  type WorkspaceProviderDraft,
} from "./workspace-provider-draft";
import type { HostConnection } from "@openducktor/frontend-core/connection/host-connection";
import { applyGitlabOrigin, gitlabDraftInstanceUrl } from "../settings/gitlab-provider-model";
import { singleGitlabAccountId } from "@openducktor/frontend-core/queries/gitlab";
import { useHostConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { requireSelectedRunner } from "@openducktor/frontend-core/queries/runners";

type Operation = { label: string; signInStartup: boolean };

/** Owns the unsaved draft and keeps its host setup until cleanup succeeds. */
export function useWorkspaceProviderSetup(
  suppliedBridge?: Pick<HostConnection, "client" | "subscribeWorkspaceProviderSetupUpdates">,
) {
  const connectionBridge = useHostConnection();
  const bridge = suppliedBridge ?? connectionBridge;
  const queryClient = useQueryClient();
  const client = bridge.client;
  const [session, setSession] = useState<WorkspaceProviderSetupSession | null>(null);
  const sessionRef = useRef(session);
  const [draft, setDraft] = useState(emptyWorkspaceProviderDraft);
  const draftRef = useRef(draft);
  const version = useRef(0);
  const edited = useRef(false);
  const [operation, setOperation] = useState<Operation | null>(null);
  const actionLock = useRef<Operation | null>(null);
  /** The check after a detection. It locks no field, so the next action waits for it. */
  const detectedCheck = useRef<Promise<void> | null>(null);
  const [isCheckingDetected, setIsCheckingDetected] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const cancellationLock = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [detectionError, setDetectionError] = useState<string | null>(null);
  const [detection, setDetection] = useState<WorkspaceProviderSetupDetection | null>(null);
  const [detectionProposal, setDetectionProposal] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const statusQuery = useQuery(setupStatusObserverOptions(client, session));
  const [areas, setAreas] = useState<string[]>([]);
  const [connection, setConnection] = useState<AzureDevOpsConnectionState>({
    status: "disconnected",
  });
  const [pat, setPat] = useState("");
  const unsubscribe = useRef<(() => void) | null>(null);
  const attempt = useRef<{
    id: string | null;
    early: Map<string, AzureDevOpsConnectionState>;
  } | null>(null);
  const accepted = useRef<string | null>(null);
  const searchedGitlabAccount = useRef<GitlabAccount | undefined>(undefined);
  const mounted = useRef(true);
  const activeWrite = useRef<Promise<unknown> | null>(null);
  const write = async <T>(request: () => Promise<T>): Promise<T> => {
    if (!mounted.current) throw new Error("Workspace setup was cancelled.");
    const pending = request();
    activeWrite.current = pending;
    try {
      const result = await pending;
      if (!mounted.current) throw new Error("Workspace setup was cancelled.");
      return result;
    } finally {
      if (activeWrite.current === pending) activeWrite.current = null;
    }
  };
  const clearStatus = () => {
    const current = sessionRef.current;
    if (current)
      void queryClient.resetQueries({
        queryKey: setupStatusOptions(client, current).queryKey,
        exact: true,
      });
  };
  const applySession = (next: WorkspaceProviderSetupSession | null) => {
    sessionRef.current = next;
    setSession(next);
  };
  const update = (updater: (current: WorkspaceProviderDraft) => WorkspaceProviderDraft) => {
    const before = draftRef.current;
    let next = updater(before);
    if (next === before) return;
    edited.current = true;
    setDetectionProposal(detection?.outcome === "detected");
    if (
      next.azure.project !== before.azure.project ||
      next.azure.organization !== before.azure.organization ||
      next.azure.serviceUrl !== before.azure.serviceUrl ||
      next.azure.deployment !== before.azure.deployment
    ) {
      next = { ...next, areaPath: "" };
      setAreas([]);
    }
    if (httpConsentUrl(next) !== httpConsentUrl(before)) next = { ...next, consent: null };
    if (next.providerId !== before.providerId) {
      next = { ...next, enabled: true, autoDetected: false };
    }
    if (
      JSON.stringify(next.github) !== JSON.stringify(before.github) ||
      JSON.stringify(next.azure) !== JSON.stringify(before.azure) ||
      next.gitlab.instanceUrl !== before.gitlab.instanceUrl ||
      next.gitlab.projectPath !== before.gitlab.projectPath
    )
      next = { ...next, autoDetected: false };
    draftRef.current = next;
    version.current += 1;
    setDraft(next);
    clearStatus();
    setError(null);
    const connectionChanged =
      next.providerId !== before.providerId ||
      next.enabled !== before.enabled ||
      JSON.stringify(next.azure) !== JSON.stringify(before.azure);
    if (connectionChanged) {
      stopListening();
      setPat("");
      setConnection({ status: "disconnected" });
    }
    if (attempt.current) {
      stopListening();
      if (connection.status === "pending") setConnection({ status: "disconnected" });
    }
  };
  const sendSelection = async (
    selection = parseWorkspaceProviderDraft(draftRef.current).selection,
  ) => {
    const current = sessionRef.current;
    if (!current) throw new Error("Choose the repository again to start provider setup.");
    const key = JSON.stringify(selection);
    if (accepted.current === key) return current;
    try {
      const next = await write(() =>
        client.workspaceProviderSetupSet({
          setupId: current.setupId,
          revision: current.revision,
          selection,
        }),
      );
      if (sessionRef.current?.setupId !== current.setupId)
        throw new Error("Workspace setup was cancelled.");
      applySession(next);
      accepted.current = key;
      return next;
    } catch (cause) {
      // The host can accept the selection before its reply is lost.
      accepted.current = null;
      throw cause;
    }
  };
  const run = async <T>(
    label: string,
    action: (owner: Operation) => Promise<T>,
    { keepError = false }: { keepError?: boolean } = {},
  ): Promise<T | undefined> => {
    if (actionLock.current || cancellationLock.current) return undefined;
    const owner = { label, signInStartup: false };
    actionLock.current = owner;
    setOperation(owner);
    if (!keepError) setError(null);
    try {
      await detectedCheck.current;
      return await action(owner);
    } catch (cause) {
      if (actionLock.current === owner && !cancellationLock.current)
        setError(`${label} failed: ${errorMessage(cause)}`);
      return undefined;
    } finally {
      // A cancelled startup can finish after the next action starts.
      if (actionLock.current === owner) {
        actionLock.current = null;
        if (mounted.current) setOperation(null);
      }
    }
  };
  const readStatus = async (ref: WorkspaceProviderSetupSession) => {
    const result = await queryClient.fetchQuery(setupStatusOptions(client, ref));
    if (
      sessionRef.current?.setupId === ref.setupId &&
      sessionRef.current.revision === ref.revision
    ) {
      if (result.connection) setConnection(result.connection);
    }
    return result;
  };
  // A GitLab draft that the user did not fill in, from selection or detection, gets the account
  // that found the repository, or the only saved account of its instance. The read can end after an edit, which then wins. A failed read
  // shows an error and leaves the draft without a link, so the readiness check still runs.
  const linkGitlabAccount = async () => {
    const draft = draftRef.current;
    const instanceUrl =
      draft.providerId === "gitlab" && draft.gitlab.accountId === null
        ? gitlabDraftInstanceUrl(draft.gitlab)
        : null;
    if (!instanceUrl) return;
    let accountId: string | null;
    try {
      const searched = searchedGitlabAccount.current;
      accountId =
        searched?.instanceUrl === instanceUrl
          ? searched.accountId
          : await singleGitlabAccountId(queryClient, instanceUrl);
    } catch (cause) {
      setError(`GitLab accounts could not load: ${errorMessage(cause)}`);
      return;
    }
    const current = draftRef.current;
    // The hook chose this link, so it is not a user edit: the detection state stays as it is.
    if (
      accountId &&
      current.providerId === "gitlab" &&
      current.gitlab.accountId === null &&
      gitlabDraftInstanceUrl(current.gitlab) === instanceUrl
    ) {
      const next = { ...current, gitlab: { ...current.gitlab, accountId } };
      draftRef.current = next;
      version.current += 1;
      setDraft(next);
      clearStatus();
    }
  };
  /** Chooses the provider. GitLab starts from the origin remote and its default account. */
  const selectProvider = (providerId: WorkspaceProviderDraft["providerId"]) => {
    update((current) => {
      const next = { ...current, providerId };
      const origin = detection?.gitlabOrigin;
      if (providerId === "gitlab" && origin && !current.gitlab.projectPath.trim())
        next.gitlab = applyGitlabOrigin(current.gitlab, origin);
      return next;
    });
    void linkGitlabAccount();
  };
  /** Fills the draft from the origin remote, unless the user edited it. */
  const detect = async () => {
    const current = sessionRef.current;
    let detected = false;
    let found: WorkspaceProviderSetupDetection | null = null;
    if (!current) return { found, detected };
    const localVersion = version.current;
    setDetecting(true);
    setDetectionError(null);
    try {
      const result = await queryClient.fetchQuery(setupDetectionOptions(client, current));
      if (sessionRef.current?.setupId !== current.setupId) return { found, detected };
      found = result;
      setDetection(result);
      if (
        !edited.current &&
        localVersion === version.current &&
        result.outcome === "detected" &&
        result.candidates[0]
      ) {
        const next = detectedWorkspaceProviderDraft(result.candidates[0].config);
        draftRef.current = next;
        setDraft(next);
        accepted.current = null;
        setDetectionProposal(false);
        await linkGitlabAccount();
        detected = true;
      } else {
        setDetectionProposal(result.outcome === "detected");
      }
    } catch (cause) {
      if (sessionRef.current?.setupId === current.setupId)
        setDetectionError(`Detection failed: ${errorMessage(cause)}`);
    } finally {
      if (sessionRef.current?.setupId === current.setupId) setDetecting(false);
    }
    return { found, detected };
  };
  /** Checks a detected provider while the user reads and edits the form. */
  const checkDetected = async (): Promise<void> => {
    const setupId = sessionRef.current?.setupId;
    const startVersion = version.current;
    const isCurrent = () =>
      mounted.current &&
      sessionRef.current?.setupId === setupId &&
      version.current === startVersion;
    try {
      const accepted = await ensureSelection();
      if (isCurrent()) await readStatus(accepted);
    } catch (cause) {
      // An edit or a new setup replaces this check.
      if (isCurrent()) setError(`Check provider readiness failed: ${errorMessage(cause)}`);
    }
  };
  const startDetectedCheck = () => {
    if (!mounted.current || !sessionRef.current) return;
    setIsCheckingDetected(true);
    const check = checkDetected().finally(() => {
      if (detectedCheck.current !== check) return;
      detectedCheck.current = null;
      if (mounted.current) setIsCheckingDetected(false);
    });
    detectedCheck.current = check;
  };
  const retryDetection = async (): Promise<WorkspaceProviderSetupDetection | null> => {
    const { found, detected } = await detect();
    if (detected) startDetectedCheck();
    return found;
  };
  const acceptDetection = () =>
    run("Check provider readiness", async () => {
      const candidate = detection?.outcome === "detected" ? detection.candidates[0] : null;
      if (!candidate) return;
      const next = {
        ...detectedWorkspaceProviderDraft(candidate.config),
        enabled: draftRef.current.enabled,
      };
      await sendSelection(parseWorkspaceProviderDraft(next).selection);
      stopListening();
      setPat("");
      setConnection({ status: "disconnected" });
      clearStatus();
      setAreas([]);
      edited.current = true;
      version.current += 1;
      draftRef.current = next;
      setDraft(next);
      setDetectionProposal(false);
      await linkGitlabAccount();
      if (next.enabled) await readStatus(await ensureSelection());
    });
  const stopListening = () => {
    unsubscribe.current?.();
    unsubscribe.current = null;
    attempt.current = null;
  };
  const discard = async (): Promise<boolean> => {
    if (cancellationLock.current || (actionLock.current && !actionLock.current.signInStartup))
      return false;
    cancellationLock.current = true;
    setIsCancelling(true);
    setError(null);
    try {
      version.current += 1;
      const current = sessionRef.current;
      if (current) {
        await write(() => client.workspaceProviderSetupDiscard({ setupId: current.setupId }));
        queryClient.removeQueries({
          queryKey: workspaceProviderSetupKeys.session(current.setupId),
        });
      }
      stopListening();
      actionLock.current = null;
      setOperation(null);
      applySession(null);
      accepted.current = null;
      setPat("");
      setConnection({ status: "disconnected" });
      return true;
    } catch (cause) {
      setError(`Cancel provider setup failed: ${errorMessage(cause)}`);
      return false;
    } finally {
      cancellationLock.current = false;
      if (mounted.current) setIsCancelling(false);
    }
  };
  const begin = async (
    repoPath: string,
    repository?: CloneRepository,
    selected?: string,
    finder: CloneRepositoryFinder = {},
  ) => {
    const runnerId = await requireSelectedRunner(queryClient, undefined, undefined, selected);
    if (
      !repository &&
      sessionRef.current?.runnerId === runnerId &&
      sessionRef.current.repoPath === repoPath
    )
      return sessionRef.current;
    if (repository) await checkCloneDestination(queryClient, runnerId, repoPath);
    if (sessionRef.current && !(await discard()))
      throw new Error("Retry provider setup cleanup before selecting another repository.");
    const next = await client.workspaceProviderSetupBegin(
      repository
        ? {
            kind: "clone",
            runnerId,
            destination: repoPath,
            repository,
            azureConnectionId: finder.azureConnectionId,
          }
        : { kind: "folder", runnerId, repoPath },
    );
    if (!mounted.current) {
      await client.workspaceProviderSetupDiscard({ setupId: next.setupId });
      throw new Error("Workspace setup was cancelled.");
    }
    applySession(next);
    searchedGitlabAccount.current = finder.gitlabAccount;
    version.current += 1;
    edited.current = false;
    accepted.current = JSON.stringify({ kind: "none" });
    const empty = emptyWorkspaceProviderDraft();
    draftRef.current = empty;
    setDraft(empty);
    setDetection(null);
    setDetectionProposal(false);
    setDetectionError(null);
    setError(null);
    clearStatus();
    setAreas([]);
    setConnection({ status: "disconnected" });
    // The next step opens with the detected provider and the branches, so no field moves there.
    const [{ detected }] = await Promise.all([
      detect(),
      queryClient.prefetchQuery(setupTargetBranchesOptions(client, next)),
    ]);
    if (detected) startDetectedCheck();
    return next;
  };
  const ensureSelection = () => {
    const parsed = parseWorkspaceProviderDraft(draftRef.current);
    // Accept incomplete input first so the host cannot retain a stale valid snapshot.
    return sendSelection(parsed.selection).then((current) => {
      if (parsed.selection.kind === "incomplete")
        throw new Error("Correct the provider fields or choose No provider.");
      return current;
    });
  };
  /** Whether the last check of the current selection passed. It waits for a check that still runs. */
  const isReady = async (): Promise<boolean> => {
    await detectedCheck.current;
    const current = sessionRef.current;
    if (!current) return false;
    const state = queryClient.getQueryState<WorkspaceProviderSetupStatus>(
      setupStatusOptions(client, current).queryKey,
    );
    return state?.status === "success" && state.data?.health?.available === true;
  };
  const check = () =>
    run("Check provider readiness", async () => {
      const current = await ensureSelection();
      const result = await readStatus(current);
      const selection = parseWorkspaceProviderDraft(draftRef.current).selection;
      if (selection.kind === "configured" && selection.config.enabled && !result.health?.available)
        throw new Error(result.health?.reason ?? "The provider is not ready.");
      return true;
    });
  const commit = async (
    details: Omit<WorkspaceProviderSetupCommit, "setupId" | "revision">,
    save: (input: WorkspaceProviderSetupCommit) => Promise<WorkspaceProviderSetupProgress>,
  ) => {
    const current = await ensureSelection();
    return write(() => save({ ...details, setupId: current.setupId, revision: current.revision }));
  };
  const skip = () =>
    run("Skip Git provider setup", async () => {
      edited.current = true;
      await sendSelection({ kind: "none" });
      stopListening();
      setPat("");
      setConnection({ status: "disconnected" });
      const next = { ...draftRef.current, providerId: null, autoDetected: false };
      draftRef.current = next;
      setDraft(next);
      version.current += 1;
      return true;
    });
  const startSignIn = () =>
    run("Microsoft sign-in", async (owner) => {
      const current = await ensureSelection();
      const selection = parseWorkspaceProviderDraft(draftRef.current).selection;
      const repository = selection.kind === "configured" ? selection.config.repository : undefined;
      if (!repository || !("deployment" in repository))
        throw new Error("Complete the Azure DevOps repository first.");
      clearStatus();
      stopListening();
      const owned: NonNullable<typeof attempt.current> = {
        id: null,
        early: new Map<string, AzureDevOpsConnectionState>(),
      };
      attempt.current = owned;
      const fingerprint = azureDevOpsConnectionConfigurationFingerprint(
        current.setupId,
        current.repoPath,
        repository,
      );
      // Events can arrive before the host returns the sign-in attempt ID.
      const stop = await bridge.subscribeWorkspaceProviderSetupUpdates((event) => {
        if (
          attempt.current !== owned ||
          sessionRef.current?.setupId !== event.setupId ||
          event.repoPath !== current.repoPath ||
          event.revision !== current.revision ||
          event.configurationFingerprint !== fingerprint
        )
          return;
        if (!owned.id) {
          owned.early.set(event.attemptId, event.state);
          return;
        }
        if (owned.id === event.attemptId) {
          setConnection(event.state);
          clearStatus();
        }
      });
      if (!mounted.current || attempt.current !== owned) {
        stop();
        return;
      }
      unsubscribe.current = stop;
      owner.signInStartup = true;
      setOperation({ ...owner });
      const code = await write(() => client.workspaceProviderSetupSignIn(current));
      if (attempt.current !== owned || sessionRef.current?.setupId !== current.setupId) return;
      owned.id = code.attemptId;
      setConnection(owned.early.get(code.attemptId) ?? { status: "pending", deviceCode: code });
      owned.early.clear();
    });
  const cancelSignIn = () =>
    run("Cancel Microsoft sign-in", async () => {
      const current = sessionRef.current;
      const id =
        attempt.current?.id ??
        (connection.status === "pending" ? connection.deviceCode.attemptId : null);
      if (current && id)
        await write(() =>
          client.workspaceProviderSetupCancelSignIn({
            setupId: current.setupId,
            revision: current.revision,
            attemptId: id,
          }),
        );
      clearStatus();
      stopListening();
      setConnection({ status: "disconnected" });
    });
  const savePat = () =>
    run("Validate PAT", async () => {
      const current = await ensureSelection();
      const result = await write(() =>
        client.workspaceProviderSetupPat({
          setupId: current.setupId,
          revision: current.revision,
          pat,
        }),
      );
      setPat("");
      stopListening();
      setConnection(result);
      clearStatus();
    });
  const disconnect = () =>
    run("Disconnect setup connection", async () => {
      const current = await sendSelection();
      await write(() => client.workspaceProviderSetupDisconnect(current));
      stopListening();
      setConnection({ status: "disconnected" });
      clearStatus();
      setPat("");
    });
  const loadAreas = () =>
    run("Load work item areas", async () => {
      const current = await ensureSelection();
      setAreas(
        await queryClient.fetchQuery(
          setupAreasOptions(client, current, draftRef.current.azure.project),
        ),
      );
    });
  const recover = () =>
    run(
      "Read setup state",
      async () => {
        const current = sessionRef.current;
        if (!current) throw new Error("Workspace setup is unavailable.");
        const value = await queryClient.fetchQuery(setupProgressOptions(client, current));
        if (!mounted.current || sessionRef.current?.setupId !== current.setupId) return;
        clearStatus();
        applySession(value);
        accepted.current = JSON.stringify(value.selection);
        setError(null);
        return value;
      },
      { keepError: true },
    );
  const complete = async () => {
    const current = sessionRef.current;
    if (current) {
      try {
        await write(() => client.workspaceProviderSetupDiscard({ setupId: current.setupId }));
      } catch (cause) {
        throw new Error(
          `Workspace is saved. Setup acknowledgement failed: ${errorMessage(cause)}. Retry to finish opening it.`,
        );
      }
      queryClient.removeQueries({ queryKey: workspaceProviderSetupKeys.session(current.setupId) });
    }
    stopListening();
    applySession(null);
    setPat("");
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stopListening();
      const current = sessionRef.current;
      const pending =
        actionLock.current?.signInStartup && !cancellationLock.current ? null : activeWrite.current;
      if (current) {
        // Sign-in startup permits cancellation. Other writes must finish before discard.
        const cleanup = async () => {
          if (pending) await Promise.allSettled([pending]);
          await client.workspaceProviderSetupDiscard({ setupId: current.setupId });
          queryClient.removeQueries({
            queryKey: workspaceProviderSetupKeys.session(current.setupId),
          });
        };
        void cleanup().catch((cause) =>
          console.error("Workspace provider setup cleanup failed", errorMessage(cause)),
        );
      }
    };
  }, [client, queryClient]);
  return {
    session,
    draft,
    update,
    pending: isCancelling ? "Cancel provider setup" : (operation?.label ?? null),
    isStartingSignIn: operation?.signInStartup ?? false,
    isCancelling,
    error,
    detecting,
    /** The provider that the detection filled in is not checked yet. */
    isCheckingDetected,
    detection,
    detectionProposal,
    detectionError,
    retryDetection,
    acceptDetection,
    selectProvider,
    /** The latest draft, for replies that arrive after the render that started them. */
    readDraft: () => draftRef.current,
    status:
      operation || isCancelling || error || statusQuery.isFetching || statusQuery.isError
        ? null
        : (statusQuery.data ?? null),
    /**
     * The last readiness check found no single matching remote. A failed check hides `status`,
     * but its fix, the Project remote field, needs this result.
     */
    remoteMappingFailed: statusQuery.data?.health?.repositoryMappingValid === false,
    areas,
    connection,
    pat,
    setPat,
    begin,
    discard,
    check,
    isReady,
    skip,
    startSignIn,
    cancelSignIn,
    savePat,
    disconnect,
    loadAreas,
    ensureSelection,
    commit,
    recover,
    complete,
    errors: parseWorkspaceProviderDraft(draft).errors,
  };
}
export type WorkspaceProviderSetupController = ReturnType<typeof useWorkspaceProviderSetup>;
