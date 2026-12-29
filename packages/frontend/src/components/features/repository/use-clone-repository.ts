import {
  cloneRepositorySchema,
  cloneUrlSchema,
  type CloneProtocol,
  type CloneRepository,
  type CloneRepositoryEntry,
  type GitlabAccount,
  REMOTE_CLONE_REPOSITORIES_CAPABILITY,
} from "@openducktor/contracts";
import { isGitlabHost, parseGitlabRemoteUrl, type RepositoryCloneUrls } from "@openducktor/core";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import { everyGitlabAccountQueryOptions } from "@openducktor/frontend-core/queries/gitlab";
import {
  checkoutSetupError,
  cloneDestination,
  providerForUrl,
  useCancelClone,
  useCloneAddress,
} from "@openducktor/frontend-core/workspaces/checkout-setup";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useAzureOrganizationConnection } from "./use-azure-organization-connection";

/** What found the repository, so the new workspace does not ask for it again. */
export type CloneRepositoryFinder = {
  gitlabAccount?: GitlabAccount | undefined;
  azureConnectionId?: string | undefined;
};

export type CloneRepositoryHandler = (
  repository: CloneRepository,
  destination: string,
  finder?: CloneRepositoryFinder,
) => Promise<void>;

type RepositoryOrigin = "url" | CloneRepository["provider"];

type CloneRepositoryInput = {
  runnerId: string;
  /** An additional checkout can only clone the configured repository. */
  configured?: RepositoryCloneUrls | undefined;
  /** The protocol that the user chose before, such as for the first checkout. */
  initialProtocol?: CloneProtocol | undefined;
  /** The folder that receives the clone until the user chooses another one. */
  defaultParent?: string | null | undefined;
  pending: boolean;
  disabled: boolean;
  onClone: CloneRepositoryHandler;
};

export type CloneRepositoryController = ReturnType<typeof useCloneRepository>;

/** The HTTPS and SSH addresses of one repository give the same key. */
const repositoryKey = (url: string) => {
  const remote = parseGitlabRemoteUrl(url);
  return (remote ? `${remote.hostname}/${remote.path}` : url).toLowerCase();
};

/** The pasted URL and its provider. The user names the provider only when nothing else can. */
function usePastedRepository(active: boolean) {
  const [value, setUrl] = useState("");
  // The choice belongs to its host. Another unknown host needs a new choice.
  const [choice, setChoice] = useState({ host: "", provider: "" });
  const url = value.trim();
  const valid = cloneUrlSchema.safeParse(url).success;
  const host = parseGitlabRemoteUrl(url)?.hostname ?? "";
  const publicProvider = providerForUrl(url);
  // A saved account names its self-managed instance.
  const canReadAccounts = useHostCapability(REMOTE_CLONE_REPOSITORIES_CAPABILITY);
  const accounts = useQuery({
    ...everyGitlabAccountQueryOptions(),
    enabled: active && canReadAccounts && valid && !publicProvider,
  });
  const instances = accounts.data?.map((account) => account.instanceUrl) ?? [];
  const detected = publicProvider ?? (isGitlabHost(host, instances) ? "gitlab" : null);
  return {
    url: value,
    setUrl,
    provider: detected ?? (choice.host === host ? choice.provider : ""),
    setProvider: (provider: string) => setChoice({ host, provider }),
    showProvider: active && valid && !detected && !accounts.isLoading,
    invalid: active && value !== "" && !valid,
  };
}

/** The folder name follows the URL until the user types a destination. */
function useCloneDestination(
  source: CloneRepository | null,
  defaultParent: string | null | undefined,
) {
  const [parent, setParent] = useState<string | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [chosenRepository, setChosenRepository] = useState<string | null>(null);
  const folder = parent ?? (source && defaultParent);
  return {
    destination: typed ?? (folder ? cloneDestination(folder, source?.url) : ""),
    type: setTyped,
    chooseParent: (folder: string) => {
      setParent(folder);
      setTyped(null);
    },
    /** A typed destination belongs to one repository, so another repository drops it. */
    chooseRepository: (url: string) => {
      const key = repositoryKey(url);
      if (key === chosenRepository) return;
      if (chosenRepository) setTyped(null);
      setChosenRepository(key);
    },
  };
}

const entryUrls = (entry: CloneRepositoryEntry | null) =>
  entry && { https: entry.url, ssh: entry.sshUrl ?? null };

export function useCloneRepository({
  runnerId,
  configured,
  initialProtocol,
  defaultParent,
  pending,
  disabled,
  onClone,
}: CloneRepositoryInput) {
  const [origin, setOrigin] = useState<RepositoryOrigin>("url");
  const [picked, setPicked] = useState<{
    entry: CloneRepositoryEntry;
    account?: GitlabAccount | undefined;
  } | null>(null);
  const entry = picked?.entry ?? null;
  // The choice stays when the user opens another provider or changes the repository.
  const [gitlabAccountId, setGitlabAccountId] = useState<string | null>(null);
  const azure = useAzureOrganizationConnection();
  const [error, setError] = useState<string | null>(null);
  const cancellation = useCancelClone();
  const pastes = origin === "url" && !configured;
  const pasted = usePastedRepository(pastes);
  const address = useCloneAddress(configured ?? entryUrls(entry), initialProtocol);
  const { provider, url } = pastes
    ? pasted
    : { provider: configured?.provider ?? origin, url: address.url };
  const parsed = cloneRepositorySchema.safeParse({ provider, url: url.trim() });
  const source = parsed.success ? parsed.data : null;
  const target = useCloneDestination(source, defaultParent);
  const path = target.destination.trim();
  const locked = disabled || pending;
  const request = source && path ? { source, path } : null;
  return {
    origin,
    entry,
    browse: (next: RepositoryOrigin) => {
      setError(null);
      setOrigin(next);
      setPicked(null);
      address.setProtocol("https");
    },
    pick: (next: CloneRepositoryEntry, account?: GitlabAccount) => {
      target.chooseRepository(next.url);
      setPicked({ entry: next, account });
    },
    gitlabAccountId,
    setGitlabAccountId,
    azure,
    protocol: address.protocol,
    setProtocol: (value: CloneProtocol) => {
      setError(null);
      address.setProtocol(value);
    },
    showProvider: pasted.showProvider,
    isConfigured: configured !== undefined,
    provider,
    url,
    destination: target.destination,
    request,
    invalidUrl: pasted.invalid,
    locked,
    pending,
    cancelling: cancellation.cancelling,
    /** Stops the running clone and keeps the input. Null while no clone runs. */
    cancel:
      pending && request && cancellation.available
        ? () => cancellation.cancel({ runnerId, destination: request.path })
        : null,
    error: error ?? cancellation.error,
    setProvider: (value: string) => {
      setError(null);
      pasted.setProvider(value);
    },
    setUrl: (value: string) => {
      setError(null);
      pasted.setUrl(value);
    },
    /** The URL is complete: the user pasted it or left the field. */
    finishUrl: (value: string) => {
      const next = value.trim();
      if (cloneUrlSchema.safeParse(next).success) target.chooseRepository(next);
    },
    setDestination: (value: string) => {
      setError(null);
      target.type(value);
    },
    chooseParent: (folder: string) => {
      setError(null);
      target.chooseParent(folder);
    },
    submit: async () => {
      if (!request || locked) return;
      setError(null);
      cancellation.reset();
      try {
        if (origin === "azure_devops" && !configured)
          await azure.handOver((azureConnectionId) =>
            onClone(request.source, request.path, { azureConnectionId }),
          );
        else await onClone(request.source, request.path, { gitlabAccount: picked?.account });
      } catch (cause) {
        if (!(await cancellation.wasCancelled())) setError(checkoutSetupError(cause));
      }
    },
  };
}
