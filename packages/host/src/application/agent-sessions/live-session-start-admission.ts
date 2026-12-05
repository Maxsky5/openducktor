import {
  defaultRuntimeProfileId,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { Effect } from "effect";
import type { HostError } from "../../effect/host-errors";
import type { RuntimeAdmissionPort } from "../../ports/runtime-admission-port";
import type { WithProcessStartAdmission } from "../workspaces/workspace-admission-service";

export const createLiveSessionStartAdmission =
  (
    runtimeAdmission: RuntimeAdmissionPort,
    withProcessStartAdmission: WithProcessStartAdmission | undefined,
    resolveProfileId?: (input: {
      repoPath: string;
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
      repoPath: string;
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
      return yield* withProcessStartAdmission
        ? withProcessStartAdmission(input.repoPath, admitted)
        : admitted;
    });
