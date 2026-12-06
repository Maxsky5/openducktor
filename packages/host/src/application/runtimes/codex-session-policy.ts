import type { CodexEffectivePolicy, CodexPolicyResolution } from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";

/** The policy of a Codex resolution. A role sandbox that the role cannot use fails the session. */
export const requireCodexPolicy = (
  resolution: CodexPolicyResolution,
): Effect.Effect<CodexEffectivePolicy, HostValidationError> =>
  resolution.ok
    ? Effect.succeed(resolution.policy)
    : Effect.fail(new HostValidationError({ field: "sandboxMode", message: resolution.problem }));
