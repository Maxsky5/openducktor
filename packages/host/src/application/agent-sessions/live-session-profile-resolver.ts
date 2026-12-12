import {
  defaultRuntimeProfileId,
  type RuntimeKind,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError, type HostError } from "../../effect/host-errors";
import type { AgentSessionLiveAdapterRegistryPort } from "../../ports/agent-session-live-adapter-port";
import type { CreateAgentSessionLiveStateServiceInput } from "./agent-session-live-state-service.types";
import { createSessionProfileResolver } from "./session-profile-resolver";
import type { createStartedSessionRoots } from "./started-session-roots";

export type LiveSessionProfileResolutionInput = {
  runnerId: string;
  workspaceId: string;
  runtimeKind: RuntimeKind;
  runtimeProfileId?: RuntimeProfileId | undefined;
  externalSessionId?: string | undefined;
  parentExternalSessionId?: string | undefined;
  workingDirectory?: string | undefined;
  model?:
    | {
        readonly providerId?: string | undefined;
        readonly runtimeProfileId?: RuntimeProfileId | undefined;
      }
    | null
    | undefined;
};

export const createLiveSessionProfileResolver = ({
  adapterRegistry,
  startedRoots,
  resolveSessionProfileId,
}: {
  adapterRegistry: AgentSessionLiveAdapterRegistryPort;
  startedRoots: ReturnType<typeof createStartedSessionRoots>;
  resolveSessionProfileId: CreateAgentSessionLiveStateServiceInput["resolveSessionProfileId"];
}) => {
  const resolver = createSessionProfileResolver({
    lookupPersisted: resolveSessionProfileId,
    readStartedRoots: resolveSessionProfileId ? undefined : startedRoots.read,
  });

  return (input: LiveSessionProfileResolutionInput): Effect.Effect<RuntimeProfileId, HostError> =>
    Effect.gen(function* () {
      const sessionId = input.externalSessionId ?? input.parentExternalSessionId;
      if (sessionId) {
        const ownerProfileId = yield* resolver.findOwnerProfileId(
          {
            runnerId: input.runnerId,
            workspaceId: input.workspaceId,
            runtimeKind: input.runtimeKind,
            externalSessionId: sessionId,
            workingDirectory: input.workingDirectory,
          },
          { adapterRegistry, probeParents: false },
        );
        if (ownerProfileId !== null) {
          if (input.runtimeProfileId !== undefined && input.runtimeProfileId !== ownerProfileId) {
            return yield* Effect.fail(
              new HostValidationError({
                field: "runtimeProfileId",
                message:
                  "The selected session belongs to a different runtime profile. Select the matching session.",
              }),
            );
          }
          return ownerProfileId;
        }
      }
      if (input.runtimeProfileId) return input.runtimeProfileId;
      if (input.model?.runtimeProfileId) return input.model.runtimeProfileId;
      return defaultRuntimeProfileId(input.runtimeKind);
    });
};
