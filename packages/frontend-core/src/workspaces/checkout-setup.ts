import {
  cloneRepositorySchema,
  REMOTE_CLONE_REPOSITORIES_CAPABILITY,
  type CloneProtocol,
  type CloneRepository,
  type CloneRepositoryListInput,
  type WorkspaceCheckoutAttachInput,
  type WorkspaceProviderSetupBegin,
} from "@openducktor/contracts";
import { availableCloneProtocol, parseGitlabRemoteUrl } from "@openducktor/core";
import { basenameForPath } from "@openducktor/path-support";
import { type QueryClient, useQueryClient, queryOptions } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { connectionHost } from "../connection/client-connection";
import { useClientConnection } from "../connection/client-connection-react";
import { useHostCapability } from "../connection/use-host-capability";
import { gitProviderLabel } from "../git/git-provider-label";
import { useSingleFlightMutation } from "../lib/use-single-flight";
import { isOutcomeUnknown } from "../lib/command-outcome";
import { resolvedPathQueryOptions } from "../queries/filesystem";
import { workspaceCatalogQueryOptions, workspaceQueryKeys } from "../queries/workspace";

export const cloneProviderOptions = cloneRepositorySchema.shape.provider.options.map((value) => ({
  value,
  label: gitProviderLabel(value),
}));

/** The provider of a public host. The user names the provider of any other host. */
export function providerForUrl(value: string): CloneRepository["provider"] | null {
  const host = parseGitlabRemoteUrl(value.trim())?.hostname;
  if (host === "github.com") return "github";
  if (host === "gitlab.com") return "gitlab";
  if (
    host === "dev.azure.com" ||
    host === "ssh.dev.azure.com" ||
    host?.endsWith(".visualstudio.com")
  )
    return "azure_devops";
  return null;
}

export const cloneRepositoriesQueryKey = "clone-repositories";

/** The list stays between two openings of a clone form, and a stale one refreshes behind its rows. */
export const cloneRepositoriesQueryOptions = (input: CloneRepositoryListInput) =>
  queryOptions({
    queryKey: [cloneRepositoriesQueryKey, input],
    queryFn: ({ client }) => connectionHost(client).listCloneRepositories(input),
    gcTime: 60 * 60_000,
    retry: false,
  });

/** The chosen folder uses the path separators of the target runner. */
export function cloneDestination(parent: string, url?: string) {
  const name =
    url
      ?.replace(/\/+$/u, "")
      .split("/")
      .at(-1)
      ?.replace(/\.git$/u, "") ?? "";
  const separator = parent.includes("\\") ? "\\" : "/";
  return parent.replace(/[\\/]+$/u, "") + separator + name;
}

export const resolveWorkspacePathQueryOptions = (runnerId: string, repoPath: string) =>
  queryOptions({
    queryKey: ["workspace-path", runnerId, repoPath],
    queryFn: ({ client }) => connectionHost(client).workspaceResolvePath({ runnerId, repoPath }),
    staleTime: 0,
    retry: false,
  });

const freshCatalog = (client: QueryClient) =>
  client.fetchQuery({ ...workspaceCatalogQueryOptions(), staleTime: 0 });

/** A new workspace must have both an unused ID and an unbound folder. */
export async function checkNewWorkspace(
  client: QueryClient,
  workspaceId: string,
  source: WorkspaceProviderSetupBegin,
) {
  const { openWorkspaces, closedWorkspaces } = await freshCatalog(client);
  if ([...openWorkspaces, ...closedWorkspaces].some((row) => row.workspaceId === workspaceId))
    throw new Error("This workspace ID is in use. Open that workspace or choose another ID.");
  if (source.kind === "clone")
    return checkCloneDestination(client, source.runnerId, source.destination);
  const resolved = await client.fetchQuery(
    resolveWorkspacePathQueryOptions(source.runnerId, source.repoPath),
  );
  if (resolved.kind !== "new")
    throw new Error("This folder belongs to a workspace. Open it from the workspace list.");
}

/** An interrupted clone can leave a folder. An attach can also leave a committed binding. */
export async function checkCloneDestination(
  client: QueryClient,
  runnerId: string,
  destination: string,
  workspaceId?: string,
) {
  const [path, catalog] = await Promise.all([
    client.fetchQuery(resolvedPathQueryOptions(runnerId, destination)),
    workspaceId ? freshCatalog(client) : undefined,
  ]);
  const repo = catalog?.openWorkspaces.find((row) => row.workspaceId === workspaceId);
  if (repo?.checkouts.some((row) => row.runnerId === runnerId))
    throw new Error(
      "This repository already has a folder on that computer. Review it under Runners.",
    );
  if (!path) return;
  const owner = await client.fetchQuery(resolveWorkspacePathQueryOptions(runnerId, path));
  if (owner.kind !== "new")
    throw new Error(
      "The destination belongs to an existing workspace. Open that workspace to continue.",
    );
  throw new Error(
    `The destination ${path} already exists. Inspect it and open the folder if Git finished, or choose a new destination.`,
  );
}

export const checkoutSetupError = (cause: unknown) =>
  isOutcomeUnknown(cause)
    ? "Result unknown. Reconnect the computer and check the repository folder under Runners before you try again."
    : cause instanceof Error
      ? cause.message
      : String(cause);

export const checkoutMutationKey = ["checkout", "edit"] as const;

export function useAttachCheckout() {
  const queryClient = useQueryClient();
  const { host } = useClientConnection();
  return useSingleFlightMutation({
    mutationKey: checkoutMutationKey,
    mutationFn: async (input: WorkspaceCheckoutAttachInput) => {
      const { workspaceId, runnerId, source } = input;
      if (source.kind === "clone")
        await checkCloneDestination(queryClient, runnerId, source.destination, workspaceId);
      return host.client.workspaceCheckoutAttach(input);
    },
    onSettled: (_, error) => {
      if (!error || isOutcomeUnknown(error))
        return queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.all });
    },
  });
}

/** The address of a repository. The user chooses HTTPS or SSH when the repository has both. */
export function useCloneAddress(
  urls: Readonly<Record<CloneProtocol, string | null>> | null,
  initialProtocol: CloneProtocol = "https",
) {
  const [chosen, setProtocol] = useState(initialProtocol);
  const protocol = availableCloneProtocol(urls, chosen);
  return {
    url: urls?.[protocol] ?? "",
    /** Undefined when the repository has no choice. */
    protocol: urls?.https && urls.ssh ? protocol : undefined,
    setProtocol,
  };
}

/**
 * Cancels the clone that runs into `destination` on a runner. The runner stops Git and removes the
 * files of the clone. The command that started the clone then fails.
 */
export function useCancelClone() {
  const { host } = useClientConnection();
  const available = useHostCapability(REMOTE_CLONE_REPOSITORIES_CAPABILITY);
  const request = useRef<Promise<boolean> | null>(null);
  const { mutateAsync, reset, isPending, error } = useSingleFlightMutation({
    mutationFn: ({ runnerId, destination }: { runnerId: string; destination: string }) =>
      host.client.gitCancelClone(runnerId, destination),
  });
  return {
    available,
    cancelling: isPending,
    error: error && `Could not cancel the clone: ${checkoutSetupError(error)}`,
    cancel: (clone: { runnerId: string; destination: string }) => {
      // The mutation keeps the error for the view.
      request.current = mutateAsync(clone).catch(() => false);
    },
    /** Forgets the cancel of an earlier clone. Call it before each clone. */
    reset: () => {
      request.current = null;
      reset();
    },
    /** True when a cancel stopped the clone, so its failure is what the user asked for. */
    wasCancelled: async () => (await request.current) === true,
  };
}

export const deriveWorkspaceNameFromRepoPath = (repoPath: string): string => {
  const path = repoPath.trim();
  return basenameForPath(path).trim() || path;
};

export const proposeWorkspaceId = (input: string): string =>
  input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "workspace";

export const uniquifyWorkspaceId = (candidate: string, existingIds: Set<string>): string => {
  if (!existingIds.has(candidate)) return candidate;
  let suffix = 2;
  while (existingIds.has(`${candidate}-${suffix}`)) suffix += 1;
  return `${candidate}-${suffix}`;
};
