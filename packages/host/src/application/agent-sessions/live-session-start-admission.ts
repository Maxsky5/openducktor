import {
  defaultRuntimeProfileId,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { ProcessStartAdmissionPort } from "../../ports/process-start-admission-port";
import type { RuntimeAdmissionPort } from "../../ports/runtime-admission-port";

export const createLiveSessionStartAdmission =
  (
    runtimeAdmission: RuntimeAdmissionPort,
    processStartAdmission: ProcessStartAdmissionPort,
    resolveProfileId?: (input: {
      runnerId: string;
      workspaceId: string;
      runtimeKind: RuntimeKind;
      runtimeProfileId?: RuntimeProfileId | undefined;
      externalSessionId?: string | undefined;
      parentExternalSessionId?: string | undefined;
      workingDirectory?: string | undefined;
      model?: { runtimeProfileId?: RuntimeProfileId | undefined } | null | undefined;
    }) => Effect.Effect<RuntimeProfileId, HostError>,
  ) =>
  <
    Input extends {
      runnerId: string;
      workspaceId: string;
      runtimeKind: RuntimeKind;
      runtimeProfileId?: RuntimeProfileId | undefined;
      externalSessionId?: string | undefined;
      parentExternalSessionId?: string | undefined;
      workingDirectory?: string | undefined;
      model?: { runtimeProfileId?: RuntimeProfileId | undefined } | null | undefined;
    },
    Success,
  >(
    operation: (
      input: Input,
      runtimeProfileId: RuntimeProfileId,
    ) => Effect.Effect<Success, HostError>,
  ) =>
  (input: Input): Effect.Effect<Success, HostError> =>
    Effect.gen(function* () {
      const profileId = resolveProfileId
        ? yield* resolveProfileId(input)
        : (input.runtimeProfileId ??
          input.model?.runtimeProfileId ??
          defaultRuntimeProfileId(input.runtimeKind));
      const admitted = runtimeAdmission.admit(profileId, operation(input, profileId));
      return yield* processStartAdmission.run(input.workspaceId, admitted);
    });
