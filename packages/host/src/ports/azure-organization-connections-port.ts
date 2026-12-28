import type {
  AzureOrganizationConnection,
  AzureOrganizationConnectionOpen,
  CloneRepository,
} from "@openducktor/contracts";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";
import type { GitProviderReadScope, GitProviderWorkspace } from "./git-provider-workspace";

type AzureOrganizationConnectionSource =
  | Exclude<AzureOrganizationConnectionOpen["source"], { kind: "workspace" }>
  | { kind: "workspace"; workspace: GitProviderReadScope };

/** A repository that a connection listed. Its address can contain a user name. */
export type AzureOrganizationRepository = {
  name: string;
  url: string;
  sshUrl?: string | null | undefined;
};

/**
 * Temporary connections that search one Azure DevOps Services organization. They stay in memory.
 * One workspace setup can take over a connection for a repository that the connection listed.
 */
export type AzureOrganizationConnectionsPort = {
  open(
    organization: string,
    source: AzureOrganizationConnectionSource,
  ): Effect.Effect<AzureOrganizationConnection, HostError>;
  get(connectionId: string): Effect.Effect<AzureOrganizationConnection, HostError>;
  repositories(connectionId: string): Effect.Effect<AzureOrganizationRepository[], HostError>;
  /** Reserves the connection for one listed repository. Returns the key of that repository. */
  claim(connectionId: string, repository: CloneRepository): Effect.Effect<string, HostError>;
  /** Makes the connection available again after a failed clone. */
  unclaim(connectionId: string): Effect.Effect<void>;
  /** Moves the connection to the staged credentials of the setup. */
  moveTo(connectionId: string, setup: GitProviderWorkspace): Effect.Effect<void, HostError>;
  /** Cancels a pending sign-in and removes the connection. */
  discard(connectionId: string): Effect.Effect<void, HostError>;
  discardAll(): Effect.Effect<void, HostError>;
};
