import { randomUUID } from "node:crypto";
import type { OpenCodeRuntimeConnection } from "@openducktor/adapters-opencode-sdk";
import { Clock, Effect } from "effect";
import { formatRuntimeProfileLabel } from "../../domain/runtimes/runtime-profile-launch-fields";
import { redactError } from "../../domain/runtimes/secret-redaction";
import { HostOperationError, toHostOperationError } from "../../effect/host-errors";
import type { RuntimeLiveSessionLifecyclePort } from "../../ports/runtime-live-session-lifecycle-port";
import type { RuntimeProfileLaunchResolver } from "../../ports/runtime-profile-launch-port";
import type { RuntimeStarterPort } from "../../ports/runtime-registry-port";
import { type ToolDiscoveryPort, validateExactToolPath } from "../../ports/tool-discovery-port";
import type { OpenCodeLiveSessionAdapterPreparer } from "../agent-sessions/opencode-live-session-adapter";
import { withNoProxyEntry } from "../../domain/runtimes/loopback-no-proxy";
import { withoutOpenDucktorMcpEnvironment } from "../mcp/openducktor-mcp-environment";
import { createRuntimeCleanup } from "../runtimes/runtime-cleanup";
import {
  createLiveSessionAttachment,
  createRuntimeSummary,
} from "../runtimes/runtime-live-session-attachment";
import {
  acquireOpenCodeStandalone,
  resolveOpenCodeGlobalConfigDirectory,
  toOpenCodePathError,
  type OpenCodeProcessOptions,
} from "./opencode-standalone-process";

export type CreateOpenCodeRuntimeStarterInput = OpenCodeProcessOptions & {
  toolDiscovery: Pick<ToolDiscoveryPort, "validateToolPath">;
  liveSessionLifecycle: RuntimeLiveSessionLifecyclePort;
  prepareLiveSessionAdapter: OpenCodeLiveSessionAdapterPreparer;
  runtimeProfileService: Pick<RuntimeProfileLaunchResolver, "resolveLaunchSettings">;
  launchDirectory: string;
  /** The MCP host bridge, or null while it does not run. */
  readMcpBridgeUrl: () => string | null;
  onConnectionReady: (connection: OpenCodeRuntimeConnection) => void;
  onConnectionClosed: (runtimeId: string) => void;
  now?: () => Date;
  runtimeId?: () => string;
};

/** Starts one owned V2 process for a profile. The orchestrator owns failed-start cleanup. */
export const createOpenCodeRuntimeStarter = (
  options: CreateOpenCodeRuntimeStarterInput,
): RuntimeStarterPort => ({
  startRuntime(input) {
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const profileLabel = formatRuntimeProfileLabel(input.profile);
        const { path: binary } = yield* validateExactToolPath(
          options.toolDiscovery,
          "opencode",
          input.configuredExecutablePath,
        );
        const launch = yield* options.runtimeProfileService.resolveLaunchSettings(input.profile, {
          includeSecrets: true,
        });
        const runtimeId = (options.runtimeId ?? randomUUID)();
        const startedAtMs = yield* Clock.currentTimeMillis;
        const startupTimeoutMs = options.startupTimeoutMs ?? 30_000;
        const launchEnv = withoutOpenDucktorMcpEnvironment(launch.env);
        const bridgeUrl = options.readMcpBridgeUrl();
        // OpenCode before 2.6 sends requests for 127.0.0.1 to the proxy of the user. The port
        // keeps the entry without an effect on the other requests of the agent and its commands.
        const processEnv = bridgeUrl
          ? { ...launchEnv, ...withNoProxyEntry(launchEnv, new URL(bridgeUrl).host) }
          : launchEnv;
        const owned = yield* acquireOpenCodeStandalone({
          ...options,
          executablePath: binary,
          workingDirectory: options.launchDirectory,
          runtimeId,
          arguments: launch.arguments,
          redact: launch.redact,
          readEnv: () => processEnv,
        });
        let startupCompleted = false;
        let stopRequested = false;
        let exitMessage: string | null = null;
        let lossBeforeStartup: string | null = null;
        const reportRuntimeExit = (message: string): void => {
          if (stopRequested || exitMessage !== null) return;
          const redactedMessage = launch.redact(message);
          if (!startupCompleted) {
            lossBeforeStartup ??= redactedMessage;
            return;
          }
          exitMessage = redactedMessage;
          input.onRuntimeExit(redactedMessage);
        };
        const reportCleanupFailure = (message: string): void => {
          if (!stopRequested && exitMessage !== null) {
            input.onRuntimeCleanupFailed(launch.redact(message));
          }
        };
        const liveSession = createLiveSessionAttachment({
          runtimeId,
          runtimeLabel: profileLabel,
          operationPrefix: "opencodeRuntime",
          lifecycle: options.liveSessionLifecycle,
          isClosed: owned.isClosed,
          closeDescription: owned.closeDescription,
        });
        const stop = createRuntimeCleanup({
          runtimeId,
          operation: "opencodeRuntime.stop",
          releaseLiveState: liveSession.release,
          stopProcess: owned.stop.pipe(
            Effect.tap(() => Effect.sync(() => options.onConnectionClosed(runtimeId))),
          ),
          onStart: () => {
            stopRequested = true;
          },
        });
        input.ownCleanup(stop);
        owned.onClose(() => {
          options.onConnectionClosed(runtimeId);
          reportRuntimeExit(owned.closeDescription() ?? `${profileLabel} V2 exited.`);
          Effect.runFork(
            liveSession.release.pipe(
              Effect.catch((cause) => Effect.sync(() => reportCleanupFailure(cause.message))),
            ),
          );
        });
        return yield* restore(
          Effect.gen(function* () {
            const connection = yield* owned.waitReady.pipe(
              Effect.mapError((cause) =>
                toOpenCodePathError(
                  cause._tag === "RuntimeExecutableIncompatibleError"
                    ? cause
                    : toHostOperationError(
                        redactError(cause, launch.redact),
                        "opencodeRuntime.startRuntime",
                      ),
                ),
              ),
            );
            const runtime = yield* createRuntimeSummary({
              kind: "opencode",
              runtimeProfileId: input.profile.id,
              runtimeId,
              runtimeRoute: { type: "local_http", endpoint: connection.endpoint },
              descriptor: input.descriptor,
              startedAt: (options.now ?? (() => new Date()))(),
            });
            const elapsedMs = (yield* Clock.currentTimeMillis) - startedAtMs;
            yield* Effect.gen(function* () {
              options.onConnectionReady(connection);
              const prepared = yield* options.prepareLiveSessionAdapter(
                runtime,
                {
                  onObservationLost: reportRuntimeExit,
                  onCleanupFailed: reportCleanupFailure,
                },
                connection,
                {
                  globalConfigDirectory: resolveOpenCodeGlobalConfigDirectory(processEnv),
                  processEnv,
                },
              );
              liveSession.adopt(prepared);
              yield* liveSession.attach;
            }).pipe(
              Effect.mapError((cause) =>
                toHostOperationError(
                  redactError(cause, launch.redact),
                  "opencodeRuntime.startRuntime",
                ),
              ),
              Effect.timeoutOrElse({
                duration: `${Math.max(0, startupTimeoutMs - elapsedMs)} millis`,
                orElse: () =>
                  Effect.fail(
                    new HostOperationError({
                      operation: "opencodeRuntime.startRuntime",
                      message: `${profileLabel} live-session startup timed out. Check the selected executable and restart ${profileLabel} from Diagnostics.`,
                    }),
                  ),
              }),
            );
            if (lossBeforeStartup !== null)
              return yield* new HostOperationError({
                operation: "opencodeRuntime.startRuntime",
                message: `${profileLabel} lost live observation during startup: ${lossBeforeStartup}`,
              });
            startupCompleted = true;
            return {
              runtime,
              configuredExecutablePath: input.configuredExecutablePath,
              effectiveExecutablePath: binary,
              stop: () =>
                stop.pipe(
                  Effect.mapError((cause) =>
                    toHostOperationError(redactError(cause, launch.redact), "opencodeRuntime.stop"),
                  ),
                ),
            };
          }),
        );
      }),
    );
  },
});
