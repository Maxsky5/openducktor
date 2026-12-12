import type { OdtCaller } from "@openducktor/contracts";
import type { OdtCallerChain } from "@openducktor/contracts/runner-link";
import { Effect } from "effect";
import type { CallerChainResolver } from "../application/agent-sessions/caller-chain-resolver";
import type { SavedOwnerResolver } from "../application/agent-sessions/saved-owner-resolver";
import type { RuntimeSessionOwner } from "../ports/workspace-session-store-port";
import { TEST_RUNNER_ID } from "./runner-id";

/** The caller chain of a caller without live parents, on the test runner. */
export const testCallerChain = (caller: OdtCaller): OdtCallerChain => ({
  runnerId: TEST_RUNNER_ID,
  runtimeKind: caller.runtime,
  nativeCaller: caller,
  sessionChain: ["runtimeSessionId" in caller ? caller.runtimeSessionId : caller.callerBindingId],
  end: "root",
});

/** The runner part and the server part of the caller resolution. */
export type ManagedCallerStubs = {
  callerChains: CallerChainResolver;
  savedOwners: SavedOwnerResolver;
};

/**
 * The runner and server parts of the caller resolution, where each caller resolves to `owner`.
 * Without an owner, a tool that resolves a caller fails the test.
 */
export const managedCallerStubs = (owner?: RuntimeSessionOwner): ManagedCallerStubs => ({
  callerChains: {
    resolve: ({ caller }) =>
      owner === undefined
        ? Effect.die(new Error("This tool does not resolve managed callers."))
        : Effect.succeed(testCallerChain(caller)),
  },
  savedOwners: {
    resolve: () =>
      owner === undefined
        ? Effect.die(new Error("This tool does not resolve managed callers."))
        : Effect.succeed(owner),
  },
});
