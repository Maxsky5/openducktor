import type {
  AzureOrganizationConnectionOpen,
  WorkspaceProviderSetupBegin,
} from "@openducktor/contracts";
import { Effect, Exit } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { AzureOrganizationConnectionsPort } from "../../ports/azure-organization-connections-port";
import type { GitProviderWorkspace } from "../../ports/git-provider-workspace";
import type { WorkspaceSettingsService } from "./workspace-settings-model";

/** Opens an approved connection for one Azure DevOps Services organization. */
export const createAzureOrganizationConnectionService = ({
  connections,
  settings,
}: {
  connections: AzureOrganizationConnectionsPort;
  settings: Pick<WorkspaceSettingsService, "getEffectiveRepoConfig">;
}) => ({
  open({ organization, source }: AzureOrganizationConnectionOpen) {
    return Effect.gen(function* () {
      if (source.kind !== "workspace") return yield* connections.open(organization, source);
      const { workspaceId, git, closed, removal } = yield* settings.getEffectiveRepoConfig(
        source.workspaceId,
        "server",
      );
      const repository = git.provider?.enabled ? git.provider.repository : undefined;
      if (
        closed ||
        removal ||
        !repository ||
        !("deployment" in repository) ||
        repository.deployment !== "services" ||
        repository.organization.toLowerCase() !== organization.toLowerCase()
      )
        return yield* new HostValidationError({
          field: "source",
          message: `Select an open workspace that uses Azure DevOps Services in the organization ${organization}.`,
        });
      return yield* connections.open(organization, {
        kind: "workspace",
        workspace: { workspaceId, git, repoPath: null },
      });
    });
  },
  get: connections.get,
  discard: connections.discard,
});
export type AzureOrganizationConnectionService = ReturnType<
  typeof createAzureOrganizationConnectionService
>;

/** The connection that a setup claimed for its cloned repository. */
export type ClaimedOrganizationConnection = { connectionId: string; repositoryKey: string };

/** Claims the connection before the clone, so no other setup can use it. A failure returns it. */
export const claimOrganizationConnection = <A, E>(
  connections: AzureOrganizationConnectionsPort,
  source: WorkspaceProviderSetupBegin,
  use: (claimed: ClaimedOrganizationConnection | null) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    if (source.kind !== "clone" || !source.azureConnectionId) return yield* use(null);
    const connectionId = source.azureConnectionId;
    const repositoryKey = yield* connections.claim(connectionId, source.repository);
    return yield* use({ connectionId, repositoryKey }).pipe(
      Effect.onExit((exit) =>
        Exit.isSuccess(exit) ? Effect.void : connections.unclaim(connectionId),
      ),
    );
  });

type ClaimOwner = {
  organizationConnection: ClaimedOrganizationConnection | null;
  credentialConfig: GitProviderWorkspace | null;
};

/** Moves the claimed connection to the staged credentials of the setup. */
export const moveClaimedConnection = (
  connections: AzureOrganizationConnectionsPort,
  setup: ClaimOwner,
  config: GitProviderWorkspace,
) =>
  Effect.gen(function* () {
    const claimed = setup.organizationConnection;
    if (!claimed) return;
    // A client can discard the connection. The next attempt then continues without it.
    setup.organizationConnection = null;
    yield* connections.moveTo(claimed.connectionId, config);
    setup.credentialConfig = config;
  });

/** Discards a connection that the setup claimed but did not use. */
export const discardClaimedConnection = (
  connections: AzureOrganizationConnectionsPort,
  setup: ClaimOwner,
) =>
  Effect.gen(function* () {
    const claimed = setup.organizationConnection;
    setup.organizationConnection = null;
    if (claimed) yield* connections.discard(claimed.connectionId);
  });
