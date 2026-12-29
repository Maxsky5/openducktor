import type { RuntimeProfileId } from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { ProcessStartAdmissionPort } from "../../ports/process-start-admission-port";
import type { RuntimeAdmissionPort } from "../../ports/runtime-admission-port";
import type { LiveSessionProfileResolutionInput } from "./live-session-profile-resolver";

export const createLiveSessionStartAdmission =
  (
    runtimeAdmission: RuntimeAdmissionPort,
    processStartAdmission: ProcessStartAdmissionPort,
    resolveProfileId: (
      input: LiveSessionProfileResolutionInput,
    ) => Effect.Effect<RuntimeProfileId, HostError>,
  ) =>
  <Input extends LiveSessionProfileResolutionInput, Success>(
    operation: (
      input: Input,
      runtimeProfileId: RuntimeProfileId,
    ) => Effect.Effect<Success, HostError>,
  ) =>
  (input: Input): Effect.Effect<Success, HostError> =>
    Effect.gen(function* () {
      const profileId = yield* resolveProfileId(input);
      const admitted = runtimeAdmission.admit(profileId, operation(input, profileId));
      return yield* processStartAdmission.run(input.workspaceId, admitted);
    });
