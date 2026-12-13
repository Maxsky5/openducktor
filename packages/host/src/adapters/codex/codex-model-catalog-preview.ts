import { type SpawnOptionsWithStdioTuple, type StdioPipe, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { toCodexModelCatalog } from "@openducktor/adapters-codex-app-server";
import {
  parseCodexAppServerRequestResult,
  type CodexAppServerModelListResponse,
  type RuntimeProfileId,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { redactError } from "../../domain/runtimes/secret-redaction";
import {
  errorMessage,
  HostOperationError,
  type HostError,
  toHostOperationError,
} from "../../effect/host-errors";
import { createRuntimeLaunch } from "../../infrastructure/process/runtime-launch";
import { resolveCodexNpmShim } from "./codex-npm-shim";
import {
  type ProcessTreeTerminator,
  shouldStartDetachedProcessGroup,
  terminateProcessTree,
  waitForChildProcessClose,
} from "../../infrastructure/process/process-tree";
import type { RuntimeProfileLaunchResolver } from "../../ports/runtime-profile-launch-port";
import type { ToolDiscoveryPort } from "../../ports/tool-discovery-port";
import { withoutOpenDucktorMcpEnvironment } from "../mcp/openducktor-mcp-environment";
import { resolveRuntimePreviewLaunch } from "../runtimes/runtime-preview-launch";
import { formatCodexAuthErrorMessage, isCodexUnauthorizedCause } from "./codex-auth-error";
import { createCodexAppServerTransport } from "./codex-app-server-transport";
import type { CodexChildProcess } from "./codex-runtime-cleanup";
import { trackManagedProcess } from "../../infrastructure/process/managed-processes";

const REQUEST_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 3_000;
const handleEarlySpawnError = () => undefined;
type CodexPreviewSpawner = (
  command: string,
  args: string[],
  options: SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, StdioPipe>,
) => CodexChildProcess;
type PreviewProcess = {
  child: CodexChildProcess;
  isClosed: () => boolean;
  transport: ReturnType<typeof createCodexAppServerTransport> | null;
};
type PreviewCleanup = { failure: HostError | null };

export const createCodexModelCatalogPreview =
  ({
    toolDiscovery,
    runtimeProfileService,
    clientVersion,
    processTreeTerminator = terminateProcessTree,
    requestTimeoutMs = REQUEST_TIMEOUT_MS,
    spawnProcess = spawn,
  }: {
    toolDiscovery: ToolDiscoveryPort;
    runtimeProfileService: Pick<RuntimeProfileLaunchResolver, "resolveLaunchSettingsById">;
    clientVersion: string;
    processTreeTerminator?: ProcessTreeTerminator;
    requestTimeoutMs?: number;
    spawnProcess?: CodexPreviewSpawner;
  }) =>
  (repoPath: string, runtimeProfileId?: RuntimeProfileId) =>
    Effect.gen(function* () {
      const preview = yield* resolveRuntimePreviewLaunch({
        kind: "codex",
        runtimeProfileId,
        runtimeProfileService,
        toolDiscovery,
      });
      const { executablePath: binary, redact, profileLabel, loginFolder } = preview;
      const command = yield* Effect.try({
        try: () =>
          createRuntimeLaunch(
            binary,
            ["app-server", ...preview.arguments],
            withoutOpenDucktorMcpEnvironment(preview.env),
            process.platform,
            resolveCodexNpmShim,
          ),
        catch: (cause) =>
          new HostOperationError({
            operation: "codexModelCatalogPreview.command",
            message: redact(errorMessage(cause)),
            cause: redactError(cause, redact),
          }),
      });
      const cleanup: PreviewCleanup = { failure: null };
      const result = yield* Effect.result(
        Effect.acquireUseRelease(
          Effect.try({
            try: () => {
              const child = spawnProcess(command.command, command.args, {
                cwd: repoPath,
                detached: shouldStartDetachedProcessGroup(process.platform),
                env: command.env,
                stdio: ["pipe", "pipe", "pipe"],
                windowsHide: command.windowsHide,
                windowsVerbatimArguments: command.windowsVerbatimArguments,
              });
              child.once("error", handleEarlySpawnError);
              trackManagedProcess(child, command.managed);
              let closed = false;
              child.once("close", () => {
                closed = true;
              });
              const previewProcess: PreviewProcess = {
                child,
                isClosed: () => closed,
                transport: null,
              };
              return previewProcess;
            },
            catch: (cause) =>
              toHostOperationError(redactError(cause, redact), "codexModelCatalogPreview.spawn"),
          }),
          (process) =>
            Effect.gen(function* () {
              const pid = process.child.pid;
              if (!pid || pid <= 0) {
                return yield* new HostOperationError({
                  operation: "codexModelCatalogPreview.spawn",
                  message: `${profileLabel} app-server started without a process ID.`,
                });
              }
              const transport = yield* Effect.try({
                try: () =>
                  createCodexAppServerTransport(
                    `catalog-preview-${randomUUID()}`,
                    process.child,
                    requestTimeoutMs,
                    () => undefined,
                    undefined,
                    redact,
                  ),
                catch: (cause) =>
                  toHostOperationError(
                    redactError(cause, redact),
                    "codexModelCatalogPreview.transport",
                  ),
              });
              process.transport = transport;
              process.child.removeListener("error", handleEarlySpawnError);
              yield* transport.request({
                method: "initialize",
                params: {
                  clientInfo: {
                    name: "openducktor",
                    title: "OpenDucktor",
                    version: clientVersion,
                  },
                  capabilities: {
                    experimentalApi: true,
                    requestAttestation: false,
                    optOutNotificationMethods: [],
                  },
                },
              });
              yield* transport.notify({ method: "initialized" });
              const data: CodexAppServerModelListResponse["data"] = [];
              let cursor: string | null = null;
              do {
                const response = yield* transport
                  .request({
                    method: "model/list",
                    params: cursor === null ? {} : { cursor },
                  })
                  .pipe(
                    Effect.mapError((cause) =>
                      isCodexUnauthorizedCause(cause)
                        ? new HostOperationError({
                            operation: "codexModelCatalogPreview.auth",
                            message: formatCodexAuthErrorMessage(
                              profileLabel,
                              loginFolder,
                              redact(errorMessage(cause)),
                            ),
                            cause: redactError(cause, redact),
                          })
                        : toHostOperationError(
                            redactError(cause, redact),
                            "codexModelCatalogPreview.modelList",
                          ),
                    ),
                  );
                const page: CodexAppServerModelListResponse = yield* Effect.try({
                  try: () => parseCodexAppServerRequestResult("model/list", response),
                  catch: (cause) =>
                    toHostOperationError(
                      redactError(cause, redact),
                      "codexModelCatalogPreview.parse",
                    ),
                });
                data.push(...page.data);
                cursor = page.nextCursor;
              } while (cursor !== null);
              return toCodexModelCatalog({ data, nextCursor: null });
            }),
          ({ child, transport, isClosed }) =>
            Effect.gen(function* () {
              const stop = child.pid
                ? processTreeTerminator({
                    pid: child.pid,
                    label: "Codex model catalog preview",
                    isClosed,
                    waitForExit: (timeoutMs) =>
                      waitForChildProcessClose(child, isClosed, timeoutMs),
                    stopTimeoutMs: STOP_TIMEOUT_MS,
                  })
                : Effect.sync(() => {
                    child.kill();
                  });
              const outcomes = yield* Effect.all(
                [
                  ...(transport
                    ? [Effect.result(transport.rejectPendingRequestsForShutdown())]
                    : []),
                  Effect.result(stop),
                  ...(transport ? [Effect.result(transport.close())] : []),
                ],
                { concurrency: 1 },
              );
              const failures = outcomes.flatMap((outcome) =>
                outcome._tag === "Failure" ? [redact(outcome.failure.message)] : [],
              );
              if (failures.length > 0) {
                cleanup.failure = new HostOperationError({
                  operation: "codexModelCatalogPreview.cleanup",
                  message: failures.join("\n"),
                });
              }
            }),
        ),
      );
      if (result._tag === "Failure") {
        const redactedFailure = toHostOperationError(
          redactError(result.failure, redact),
          "codexModelCatalogPreview.read",
        );
        if (cleanup.failure) {
          return yield* new HostOperationError({
            operation: "codexModelCatalogPreview.readAndCleanup",
            message: `${redactedFailure.message}\nCleanup also failed: ${cleanup.failure.message}`,
            cause: redactedFailure,
          });
        }
        return yield* Effect.fail(redactedFailure);
      }
      if (cleanup.failure) return yield* Effect.fail(cleanup.failure);
      return result.success;
    });
