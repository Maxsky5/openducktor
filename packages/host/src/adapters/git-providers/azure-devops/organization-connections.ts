import type { PublicClientApplication } from "@azure/msal-node";
import type { AzureDevOpsRepository } from "@openducktor/contracts";
import { azureDevOpsRepositoryKey } from "@openducktor/core";
import { randomUUID } from "node:crypto";
import { Effect, Exit } from "effect";
import { z } from "zod";
import {
  HostOperationError,
  HostValidationError,
  toHostOperationError,
} from "../../../effect/host-errors";
import type { AzureDevOpsConnectionPort } from "../../../ports/azure-devops-connection-port";
import type {
  AzureOrganizationConnectionsPort,
  AzureOrganizationRepository,
} from "../../../ports/azure-organization-connections-port";
import type {
  GitProviderReadScope,
  GitProviderWorkspace,
} from "../../../ports/git-provider-workspace";
import { connectionScope, readConnectionScopes, type ReadOnlineFolders } from "./connection-scope";
import { loadConnection, saveConnection } from "./connection-storage";
import type { AzureDevOpsCredentialIndex } from "./credential-index";
import type { AzureDevOpsProtectedStorage } from "./protected-storage";
import { parseAzureDevOpsRepositoryUrl } from "./repository-identity";
import { createAzureDevOpsRestClient, type AzureDevOpsFetch } from "./rest-client";

const repositorySchema = z.object({
  name: z.string().min(1),
  project: z.object({ name: z.string().min(1) }),
  remoteUrl: z.string().min(1),
  sshUrl: z.string().nullish(),
  isDisabled: z.boolean().nullish(),
});

type OrganizationConnection = {
  organization: string;
  workspace: GitProviderWorkspace;
  /** The staged connection adapter needs a repository. The empty names match no real one. */
  repository: AzureDevOpsRepository;
  /** The repositories that opened the connection, until the first search reads them. */
  verified: AzureOrganizationRepository[] | null;
  listed: ReadonlySet<string>;
  claimed: boolean;
};

const invalid = (message: string) =>
  new HostValidationError({ field: "azureOrganizationConnection", message });

/** Keeps organization connections in the staged credentials of the workspace setup. */
export const createAzureOrganizationConnections = ({
  staged,
  protectedStorage,
  credentialIndex,
  readOnlineFolders,
  fetchImplementation,
}: {
  staged: {
    connection: AzureDevOpsConnectionPort;
    storage: AzureDevOpsProtectedStorage;
    applications: Map<string, PublicClientApplication>;
    createApplication(scope: string): Effect.Effect<PublicClientApplication, HostValidationError>;
  };
  protectedStorage: AzureDevOpsProtectedStorage;
  credentialIndex: AzureDevOpsCredentialIndex;
  readOnlineFolders: ReadOnlineFolders;
  fetchImplementation?: AzureDevOpsFetch | undefined;
}) => {
  const connections = new Map<string, OrganizationConnection>();
  const { connection, storage, applications } = staged;
  const saved = { credentialIndex, protectedStorage, readOnlineFolders };
  const client = createAzureDevOpsRestClient({
    connection,
    rejectedCredentialAdvice: "Sign in again or enter another PAT.",
    ...(fetchImplementation && { fetchImplementation }),
  });

  const requireConnection = (connectionId: string) => {
    const found = connections.get(connectionId);
    return found
      ? Effect.succeed(found)
      : Effect.fail(invalid("The Azure DevOps connection is no longer open. Connect again."));
  };
  const requireUnclaimed = (connectionId: string) =>
    Effect.flatMap(requireConnection(connectionId), (found) =>
      found.claimed
        ? Effect.fail(invalid("A workspace setup already uses this Azure DevOps connection."))
        : Effect.succeed(found),
    );
  const scopeOf = ({ workspace, repository }: OrganizationConnection) =>
    connectionScope(workspace, repository);

  const listRepositories = (found: OrganizationConnection) =>
    Effect.gen(function* () {
      const values = yield* client.readContinuationPages(found.workspace, found.repository, {
        operation: "list repositories",
        path: "git/repositories",
        organizationWide: true,
      });
      const parsed = z.array(repositorySchema).safeParse(values);
      if (!parsed.success)
        return yield* new HostOperationError({
          operation: "azureDevOps.organization.repositories",
          message: "Azure DevOps returned an unknown repository list. Retry the search.",
        });
      const active = parsed.data.filter(({ isDisabled }) => isDisabled !== true);
      found.listed = new Set(
        active.map(({ project, name }) =>
          azureDevOpsRepositoryKey({ ...found.repository, project: project.name, name }),
        ),
      );
      return active.map(({ name, project, remoteUrl, sshUrl }) => ({
        name: `${project.name}/${name}`,
        url: remoteUrl,
        sshUrl,
      }));
    });

  /** Copies the saved connection into memory. It writes nothing to the source. */
  const stageSavedConnection = (scope: string, source: GitProviderReadScope) =>
    Effect.gen(function* () {
      const repository = source.git.provider?.repository;
      const [savedScope, ...others] =
        repository && "deployment" in repository
          ? yield* readConnectionScopes(saved, source, repository)
          : [];
      // The user approved the connection of the workspace. Do not choose between two accounts.
      if (others.length > 0)
        return yield* invalid(
          "Several Azure DevOps connections match the selected workspace. Select another workspace or connect an account.",
        );
      const stored = savedScope ? yield* loadConnection(protectedStorage, savedScope) : null;
      if (!savedScope || !stored)
        return yield* invalid(
          "The selected workspace has no saved Azure DevOps connection. Select another workspace or connect an account.",
        );
      if (stored.kind === "cloud") {
        const application = yield* staged.createApplication(scope);
        const store = yield* protectedStorage.open(savedScope, "msal");
        const found = yield* Effect.tryPromise({
          try: async () => {
            const cache = await store.load();
            if (cache === null) return false;
            const tokens = application.getTokenCache();
            tokens.deserialize(cache);
            const accounts = await tokens.getAllAccounts();
            // The approval covers one account. An older sign-in can leave others in the cache.
            for (const account of accounts)
              if (account.homeAccountId !== stored.homeAccountId)
                await tokens.removeAccount(account);
            return accounts.some(({ homeAccountId }) => homeAccountId === stored.homeAccountId);
          },
          catch: (cause) =>
            toHostOperationError(cause, "azureDevOps.organization.readSource", {
              message:
                "Failed to read the saved Azure DevOps sign-in. Select another workspace or connect an account.",
            }),
        });
        if (!found)
          return yield* invalid(
            "The saved Azure DevOps account is no longer available. Select another workspace or connect an account.",
          );
      }
      yield* saveConnection(storage, scope, stored);
    });

  const stateOf = (connectionId: string, found: OrganizationConnection) =>
    connection.getState(found.workspace, found.repository).pipe(
      Effect.map((state) => ({
        connectionId,
        organization: found.organization,
        state,
      })),
    );

  const discard = (connectionId: string) =>
    Effect.gen(function* () {
      const found = connections.get(connectionId);
      if (!found) return;
      connections.delete(connectionId);
      yield* connection.disconnect(found.workspace, found.repository);
      applications.delete(scopeOf(found));
    });

  return {
    /** True for the staged workspace ID of an open organization connection. */
    owns: (workspaceId: string) => connections.has(workspaceId),
    open: (organization, source) =>
      Effect.suspend(() => {
        const connectionId = randomUUID();
        const opened: OrganizationConnection = {
          organization,
          workspace: { workspaceId: connectionId, repoPath: "", git: {} },
          repository: {
            providerId: "azure_devops",
            deployment: "services",
            serviceUrl: "https://dev.azure.com",
            organization,
            project: "",
            name: "",
          },
          verified: null,
          listed: new Set(),
          claimed: false,
        };
        connections.set(connectionId, opened);
        return Effect.gen(function* () {
          if (source.kind === "sign_in") {
            yield* connection.startCloudSignIn(opened.workspace, opened.repository);
          } else {
            const scope = scopeOf(opened);
            if (source.kind === "pat")
              yield* saveConnection(storage, scope, { kind: "server_pat", pat: source.pat });
            else yield* stageSavedConnection(scope, source.workspace);
            opened.verified = yield* listRepositories(opened);
          }
          yield* requireConnection(connectionId);
          return yield* stateOf(connectionId, opened);
        }).pipe(
          Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : discard(connectionId))),
        );
      }),
    get: (connectionId) =>
      Effect.flatMap(requireConnection(connectionId), (found) => stateOf(connectionId, found)),
    repositories: (connectionId) =>
      Effect.gen(function* () {
        const found = yield* requireUnclaimed(connectionId);
        const { verified } = found;
        found.verified = null;
        return verified ?? (yield* listRepositories(found));
      }),
    claim: (connectionId, { provider, url }) =>
      Effect.gen(function* () {
        const found = yield* requireUnclaimed(connectionId);
        const repository = provider === "azure_devops" ? parseAzureDevOpsRepositoryUrl(url) : null;
        const key = repository && azureDevOpsRepositoryKey(repository);
        if (!key || !found.listed.has(key))
          return yield* invalid(
            "Select a repository from the search results of this Azure DevOps connection.",
          );
        found.claimed = true;
        return key;
      }),
    unclaim: (connectionId) =>
      Effect.sync(() => {
        const found = connections.get(connectionId);
        if (found) found.claimed = false;
      }),
    moveTo: (connectionId, setup) =>
      Effect.gen(function* () {
        const found = yield* requireConnection(connectionId);
        const repository = setup.git.provider?.repository;
        const from = scopeOf(found);
        const stored = yield* loadConnection(storage, from);
        if (!stored || !repository || !("deployment" in repository))
          return yield* invalid("The Azure DevOps connection is not ready. Connect again.");
        const to = connectionScope(setup, repository);
        yield* saveConnection(storage, to, stored);
        const application = applications.get(from);
        if (application) applications.set(to, application);
        yield* discard(connectionId);
      }),
    discard,
    discardAll: () => Effect.forEach([...connections.keys()], discard, { discard: true }),
  } satisfies AzureOrganizationConnectionsPort & { owns(workspaceId: string): boolean };
};
