import type {
  RunnerCredential,
  RunnerForgetPreview,
  RunnerRegistration,
  RunnerSummary,
  RunnerTokenIssued,
  RunnerTokenSummary,
  RunnerWorkspaceRef,
} from "@openducktor/contracts";
import type { Effect, Redacted } from "effect";
import type { HostError } from "../effect/host-errors";

type Registration = Pick<
  RunnerSummary,
  "runnerId" | "kind" | "displayName" | "platform" | "appVersion"
> & { revokedAtMs: number | null };

/** Only the registration store checks the proof that admitted a remote link. */
export type RemoteRunnerAuthority = {
  readonly kind: "remote";
  readonly runnerId: string;
  readonly displayName?: string;
  readonly proof: Redacted.Redacted;
};
export type RunnerAuthority =
  | { readonly kind: "embedded"; readonly runnerId: string }
  | RemoteRunnerAuthority;

export type RunnerRegistrationPort = {
  list(): Effect.Effect<Registration[], HostError>;
  /**
   * The workspaces of each runner. After its first use, No project belongs to each runner that is
   * not revoked, without a saved binding.
   */
  listBindings(scope?: Partial<RunnerWorkspaceRef>): Effect.Effect<RunnerWorkspaceRef[], HostError>;
  describe(
    authority: RunnerAuthority,
    metadata: { appVersion: string; platform: string | null },
  ): Effect.Effect<void, HostError>;
  authorize(authority: RunnerAuthority, workspaceId?: string): Effect.Effect<void, HostError>;
  authenticate(credential: string): Effect.Effect<RemoteRunnerAuthority, HostError>;
  redeem(
    token: string,
    registration: RunnerRegistration,
  ): Effect.Effect<RunnerCredential, HostError>;
  rename(runnerId: string, displayName: string): Effect.Effect<void, HostError>;
  revoke(runnerId: string): Effect.Effect<void, HostError>;
  previewForget(runnerId: string): Effect.Effect<RunnerForgetPreview, HostError>;
  /** Deletes a revoked remote runner with its session records and unassigns its tasks. */
  forget(runnerId: string): Effect.Effect<void, HostError>;
  issueToken(
    serverUrl: string,
    targetRunnerId?: string,
  ): Effect.Effect<RunnerTokenIssued, HostError>;
  listTokens(): Effect.Effect<RunnerTokenSummary[], HostError>;
  revokeToken(tokenId: string): Effect.Effect<void, HostError>;
};
