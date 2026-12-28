import { randomUUID } from "node:crypto";
import {
  loadOpencodeModelCatalogFromConnection,
  type OpenCodeRuntimeConnection,
} from "@openducktor/adapters-opencode-sdk";
import type { RuntimeProfileId } from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import { Cause, Effect, Exit } from "effect";
import { redactError } from "../../domain/runtimes/secret-redaction";
import { errorMessage, HostOperationError, toHostOperationError } from "../../effect/host-errors";
import type { RuntimeProfileLaunchResolver } from "../../ports/runtime-profile-launch-port";
import type { ToolDiscoveryPort } from "../../ports/tool-discovery-port";
import { withoutOpenDucktorMcpEnvironment } from "../mcp/openducktor-mcp-environment";
import { resolveRuntimePreviewLaunch } from "../runtimes/runtime-preview-launch";
import {
  acquireOpenCodeStandalone,
  toOpenCodePathError,
  type OpenCodeStandaloneOptions,
} from "./opencode-standalone-process";

export const createOpenCodeModelCatalogPreview =
  (
    options: OpenCodeStandaloneOptions & {
      toolDiscovery: ToolDiscoveryPort;
      runtimeProfileService: Pick<RuntimeProfileLaunchResolver, "resolveLaunchSettingsById">;
      readModelCatalog?: (
        repoPath: string,
        connection: OpenCodeRuntimeConnection,
        signal: AbortSignal,
      ) => Promise<AgentModelCatalog>;
      readTimeoutMs?: number;
    },
  ) =>
  (repoPath: string, runtimeProfileId?: RuntimeProfileId) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const preview = yield* resolveRuntimePreviewLaunch({
          kind: "opencode",
          runtimeProfileId,
          runtimeProfileService: options.runtimeProfileService,
          toolDiscovery: options.toolDiscovery,
        });
        const { executablePath, redact, profileLabel } = preview;
        const processEnv = withoutOpenDucktorMcpEnvironment(preview.env);
        const owned = yield* acquireOpenCodeStandalone({
          ...options,
          executablePath,
          workingDirectory: repoPath,
          runtimeId: randomUUID(),
          arguments: preview.arguments,
          redact,
          readEnv: () => processEnv,
        });
        const read = yield* Effect.exit(
          restore(
            Effect.gen(function* () {
              const connection = yield* owned.waitReady.pipe(
                Effect.mapError((cause) =>
                  toOpenCodePathError(
                    cause._tag === "RuntimeExecutableIncompatibleError"
                      ? cause
                      : toHostOperationError(
                          redactError(cause, redact),
                          "opencodeModelCatalogPreview.start",
                        ),
                  ),
                ),
              );
              return yield* Effect.tryPromise({
                try: (signal) =>
                  (options.readModelCatalog ?? loadOpencodeModelCatalogFromConnection)(
                    repoPath,
                    connection,
                    signal,
                  ),
                catch: (cause) => {
                  const redactedCause = redactError(cause, redact);
                  return new HostOperationError({
                    operation: "opencodeModelCatalogPreview.read",
                    message: `${profileLabel}: ${redact(errorMessage(redactedCause))}`,
                    cause: redactedCause,
                  });
                },
              }).pipe(
                Effect.timeoutOrElse({
                  duration: `${options.readTimeoutMs ?? 30_000} millis`,
                  orElse: () =>
                    Effect.fail(
                      new HostOperationError({
                        operation: "opencodeModelCatalogPreview.read",
                        message: `${profileLabel} did not return its model catalog. Retry the model list.`,
                      }),
                    ),
                }),
              );
            }),
          ),
        );
        const cleanup = yield* Effect.exit(owned.stop);
        if (Exit.isFailure(cleanup))
          return yield* new HostOperationError({
            operation: "opencodeModelCatalogPreview.cleanup",
            message: redact(
              `${Exit.isFailure(read) ? Cause.pretty(read.cause) + "\n" : ""}Cleanup failed: ${Cause.pretty(cleanup.cause)}`,
            ),
          });
        return yield* Exit.isFailure(read)
          ? Effect.failCause(read.cause)
          : Effect.succeed(read.value);
      }),
    );
