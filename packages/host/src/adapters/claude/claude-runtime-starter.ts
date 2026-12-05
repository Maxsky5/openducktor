import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { formatRuntimeProfileLabel } from "../../domain/runtimes/runtime-profile-launch-fields";
import { redactError } from "../../domain/runtimes/secret-redaction";
import { HostValidationError, toHostOperationError } from "../../effect/host-errors";
import {
  RuntimeExecutableIncompatibleError,
  type RuntimeExecutableProbePort,
} from "../../ports/runtime-executable-probe-port";
import type { RuntimeLiveSessionLifecyclePort } from "../../ports/runtime-live-session-lifecycle-port";
import type { RuntimeProfileLaunchResolver } from "../../ports/runtime-profile-launch-port";
import type { RuntimeStarterPort } from "../../ports/runtime-registry-port";
import { type ToolDiscoveryPort, validateExactToolPath } from "../../ports/tool-discovery-port";
import type { ClaudeLiveSessionAdapterPreparer } from "../agent-sessions/claude-live-session-adapter-contract";
import { withoutOpenDucktorMcpEnvironment } from "../mcp/openducktor-mcp-environment";
import {
  createLiveSessionAttachment,
  createRuntimeSummary,
} from "../runtimes/runtime-live-session-attachment";

export type CreateClaudeRuntimeStarterInput = {
  liveSessionLifecycle: RuntimeLiveSessionLifecyclePort;
  now?: () => Date;
  prepareLiveSessionAdapter: ClaudeLiveSessionAdapterPreparer;
  runtimeProfileService: Pick<RuntimeProfileLaunchResolver, "resolveLaunchSettings">;
  runtimeId?: () => string;
  runtimeExecutableProbe: RuntimeExecutableProbePort;
  toolDiscovery: ToolDiscoveryPort;
};

/** Starts one Claude host service for a profile. Each start probes the saved executable again. */
export const createClaudeRuntimeStarter = ({
  liveSessionLifecycle,
  now = () => new Date(),
  prepareLiveSessionAdapter,
  runtimeProfileService,
  runtimeId = () => randomUUID(),
  runtimeExecutableProbe,
  toolDiscovery,
}: CreateClaudeRuntimeStarterInput): RuntimeStarterPort => ({
  startRuntime(input) {
    return Effect.gen(function* () {
      const profileLabel = formatRuntimeProfileLabel(input.profile);
      const { path: executablePath } = yield* validateExactToolPath(
        toolDiscovery,
        "claude",
        input.configuredExecutablePath,
      );
      const launch = yield* runtimeProfileService.resolveLaunchSettings(input.profile, {
        includeSecrets: true,
      });
      yield* runtimeExecutableProbe
        .probeExecutable(executablePath, {
          env: withoutOpenDucktorMcpEnvironment(launch.env),
          arguments: launch.arguments,
        })
        .pipe(
          Effect.mapError((cause) => {
            const redacted = redactError(cause, launch.redact);
            if (cause instanceof RuntimeExecutableIncompatibleError) {
              return new HostValidationError({
                field: "agentRuntimes.claude.executablePath",
                message: redacted.message,
                cause: redacted,
              });
            }
            return toHostOperationError(redacted, "claudeRuntime.probeExecutable", {
              executablePath,
            });
          }),
        );

      const nextRuntimeId = runtimeId();
      const runtime = yield* createRuntimeSummary({
        kind: "claude",
        runtimeProfileId: input.profile.id,
        runtimeId: nextRuntimeId,
        runtimeRoute: { type: "host_service", identity: nextRuntimeId },
        descriptor: input.descriptor,
        startedAt: now(),
      });

      const preparedLiveSession = yield* prepareLiveSessionAdapter(
        runtime,
        executablePath,
        launch,
      ).pipe(
        Effect.mapError((cause) =>
          toHostOperationError(
            redactError(cause, launch.redact),
            "claudeRuntime.prepareLiveSessionAdapter",
            {
              runtimeId: nextRuntimeId,
            },
          ),
        ),
      );

      // Claude owns no process. Its live adapter (and SDK helper worker) is the only resource.
      const liveSession = createLiveSessionAttachment({
        runtimeId: nextRuntimeId,
        runtimeLabel: profileLabel,
        operationPrefix: "claudeRuntime",
        lifecycle: liveSessionLifecycle,
        isClosed: () => false,
        closeDescription: () => null,
      });
      liveSession.adopt(preparedLiveSession);
      // The host owns the prepared adapter until startup returns its handle. A failed start
      // leaves its cleanup to the host.
      input.ownCleanup(liveSession.release);
      yield* liveSession.attach;

      return {
        runtime,
        configuredExecutablePath: input.configuredExecutablePath,
        effectiveExecutablePath: executablePath,
        stop: () => liveSession.release,
      };
    });
  },
});
