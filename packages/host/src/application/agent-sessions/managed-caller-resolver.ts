import type { OdtCaller } from "@openducktor/contracts";
import { Effect } from "effect";
import type { RuntimeSessionOwner } from "../../ports/workspace-session-store-port";
import type { CallerChainResolver } from "./caller-chain-resolver";
import type { ManagedCallerResolverError, SavedOwnerResolver } from "./saved-owner-resolver";

export type { ManagedCallerResolverError } from "./saved-owner-resolver";

export type ManagedCallerResolverInput = {
  workspaceId: string;
  caller: OdtCaller;
};

/** Resolves a runtime caller to its saved root session and workflow role. */
export type ManagedCallerResolver = {
  resolve(
    input: ManagedCallerResolverInput,
  ): Effect.Effect<RuntimeSessionOwner, ManagedCallerResolverError>;
};

/**
 * The runner part and the server part of the caller resolution: the runner reads the caller chain
 * from its live sessions, and the server finds the saved owner in it.
 */
export const composeManagedCallerResolver = (
  chains: CallerChainResolver,
  savedOwners: SavedOwnerResolver,
): ManagedCallerResolver => ({
  resolve: (input) =>
    chains
      .resolve(input)
      .pipe(
        Effect.flatMap((chain) => savedOwners.resolve({ workspaceId: input.workspaceId, chain })),
      ),
});
