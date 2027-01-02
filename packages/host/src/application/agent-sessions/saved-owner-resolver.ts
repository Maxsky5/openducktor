import type { OdtCallerChain, OdtCallerChainEnd } from "@openducktor/contracts/runner-link";
import { isNoProjectWorkspace } from "@openducktor/contracts";
import { Effect } from "effect";
import { requireCheckout } from "../../domain/workspace-checkout";
import type { HostError } from "../../effect/host-errors";
import type { TaskStoreError } from "../../ports/task-repository-ports";
import type {
  RuntimeSessionOwner,
  WorkspaceSessionStorePort,
} from "../../ports/workspace-session-store-port";
import type {
  WorkspaceSettingsError,
  WorkspaceSettingsService,
} from "../workspaces/workspace-settings-service";
import { unmanagedCaller } from "./managed-caller-error";

export type ManagedCallerResolverError = HostError | TaskStoreError | WorkspaceSettingsError;

type SavedOwnerResolverInput = { workspaceId: string; chain: OdtCallerChain };

/** Finds the saved root session and workflow role of a caller chain of one runner. */
export type SavedOwnerResolver = {
  resolve(
    input: SavedOwnerResolverInput,
  ): Effect.Effect<RuntimeSessionOwner, ManagedCallerResolverError>;
};

export type CreateSavedOwnerResolverInput = {
  /** The runner of the link that sends the chains. */
  runnerId: string;
  workspaceSettings: Pick<WorkspaceSettingsService, "getLocalRepoConfig">;
  workspaceSessions: Pick<WorkspaceSessionStorePort, "listRuntimeOwners">;
  stagedOwners?: ((workspaceId: string) => readonly RuntimeSessionOwner[]) | undefined;
};

const END_REASONS = {
  root: "does not belong to a task or an active Workspace Session of this workspace",
  conflicting_parent_links: "has conflicting session parent links",
  cycle: "has session parent links that contain a cycle",
} as const satisfies Record<OdtCallerChainEnd, string>;

export const createSavedOwnerResolver = ({
  runnerId,
  workspaceSettings,
  workspaceSessions,
  stagedOwners,
}: CreateSavedOwnerResolverInput): SavedOwnerResolver => ({
  resolve: ({ workspaceId, chain }) =>
    Effect.gen(function* () {
      const caller = chain.nativeCaller;
      if (chain.runnerId !== runnerId)
        return yield* unmanagedCaller(caller, "does not belong to this runner");
      if (!isNoProjectWorkspace(workspaceId))
        yield* requireCheckout(yield* workspaceSettings.getLocalRepoConfig(workspaceId));
      const externalSessionIds = chain.sessionChain;
      const saved = yield* workspaceSessions.listRuntimeOwners({
        workspaceId,
        filter: { runtimeKind: chain.runtimeKind, externalSessionIds, runnerId },
      });
      const owners = [
        ...saved,
        ...(stagedOwners?.(workspaceId) ?? []).filter(
          (owner) =>
            owner.runtimeKind === chain.runtimeKind &&
            externalSessionIds.includes(owner.externalSessionId) &&
            !saved.some((record) => record.externalSessionId === owner.externalSessionId),
        ),
      ];
      // The first session of the chain with an owner is the root that the caller works for.
      for (const sessionId of externalSessionIds) {
        const matches = owners.filter((owner) => owner.externalSessionId === sessionId);
        const [owner] = matches;
        if (matches.length > 1) {
          return yield* unmanagedCaller(
            caller,
            "has a root session that more than one task or Workspace Session owns",
          );
        }
        if (owner) {
          if (owner.kind === "workspace" && owner.archived) {
            return yield* unmanagedCaller(caller, "belongs to an archived Workspace Session");
          }
          return owner;
        }
      }
      return yield* unmanagedCaller(caller, END_REASONS[chain.end]);
    }),
});
