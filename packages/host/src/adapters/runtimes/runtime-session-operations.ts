import {
  type RuntimeInstanceSummary,
  type RuntimeKind,
  type RuntimeRoute,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostResourceError, HostValidationError } from "../../effect/host-errors";
import type { CodexAppServerPort } from "../../ports/codex-app-server-port";
import type { RuntimeRegistryError, RuntimeSessionTarget } from "../../ports/runtime-registry-port";
import { probeCodexSessionStatus } from "../codex/codex-session-status-probe";
import { stopCodexSession } from "../codex/codex-session-stop";
import type { CodexDirectoryMatcher } from "../codex/codex-directory-identity";

export type ClaudeRuntimeSessionOperationsPort = {
  stopSession(
    input: RuntimeSessionTarget,
    runtime?: RuntimeInstanceSummary,
  ): Effect.Effect<void, unknown>;
  probeSessionStatus(
    input: RuntimeSessionTarget,
    runtime?: RuntimeInstanceSummary,
  ): Effect.Effect<{ supported: boolean; hasLiveSession: boolean }, unknown>;
};

export type RuntimeSessionOperations = {
  stopSession(
    input: RuntimeSessionTarget,
    runtime: RuntimeInstanceSummary,
  ): Effect.Effect<void, RuntimeRegistryError>;
  probeSessionStatus(
    input: RuntimeSessionTarget,
    runtime: RuntimeInstanceSummary,
  ): Effect.Effect<{ supported: boolean; hasLiveSession: boolean }, RuntimeRegistryError>;
};

export type RuntimeSessionOperationsByKind = Record<RuntimeKind, RuntimeSessionOperations>;

export type CreateRuntimeSessionOperationsInput = {
  opencode: RuntimeSessionOperations;
  codexAppServer: Pick<CodexAppServerPort, "request">;
  directoriesMatch: CodexDirectoryMatcher;
  claudeAgentSdk: ClaudeRuntimeSessionOperationsPort;
  antigravity: RuntimeSessionOperations;
};

const toSessionOperationError = (
  resource: string,
  operation: string,
  cause: unknown,
): HostResourceError =>
  new HostResourceError({
    resource,
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
    cause,
  });

const createCodexSessionOperations = (
  codexAppServer: Pick<CodexAppServerPort, "request">,
  directoriesMatch: CodexDirectoryMatcher,
): RuntimeSessionOperations => ({
  stopSession(input, runtime) {
    return Effect.gen(function* () {
      const runtimeId = yield* requireStdioRuntimeId(runtime.runtimeRoute, "Codex app-server");
      return yield* stopCodexSession({
        codexAppServer,
        directoriesMatch,
        runtimeId,
        externalSessionId: input.externalSessionId,
        workingDirectory: input.workingDirectory,
      });
    });
  },
  probeSessionStatus(input, runtime) {
    return Effect.gen(function* () {
      const runtimeId = yield* requireStdioRuntimeId(runtime.runtimeRoute, "Codex app-server");
      return yield* probeCodexSessionStatus({
        codexAppServer,
        directoriesMatch,
        runtimeId,
        externalSessionId: input.externalSessionId,
        workingDirectory: input.workingDirectory,
      });
    });
  },
});

const createClaudeSessionOperations = (
  claudeAgentSdk: ClaudeRuntimeSessionOperationsPort,
): RuntimeSessionOperations => ({
  stopSession(input, runtime) {
    return claudeAgentSdk
      .stopSession(input, runtime)
      .pipe(
        Effect.mapError((cause) =>
          toSessionOperationError("claudeAgentSdk", "runtimeRegistry.stopClaudeSession", cause),
        ),
      );
  },
  probeSessionStatus(input, runtime) {
    return claudeAgentSdk
      .probeSessionStatus(input, runtime)
      .pipe(
        Effect.mapError((cause) =>
          toSessionOperationError(
            "claudeAgentSdk",
            "runtimeRegistry.probeClaudeSessionStatus",
            cause,
          ),
        ),
      );
  },
});

export const createRuntimeSessionOperations = ({
  codexAppServer,
  directoriesMatch,
  claudeAgentSdk,
  antigravity,
  opencode,
}: CreateRuntimeSessionOperationsInput) =>
  ({
    opencode,
    codex: createCodexSessionOperations(codexAppServer, directoriesMatch),
    claude: createClaudeSessionOperations(claudeAgentSdk),
    antigravity,
  }) satisfies RuntimeSessionOperationsByKind;

const requireStdioRuntimeId = (runtimeRoute: RuntimeRoute, runtimeLabel: string) =>
  Effect.gen(function* () {
    if (runtimeRoute.type === "stdio") {
      return runtimeRoute.identity;
    }
    return yield* Effect.fail(
      new HostValidationError({
        field: "runtimeRoute",
        message: `${runtimeLabel} operations require a stdio runtime route.`,
        details: { runtimeRouteType: runtimeRoute.type },
      }),
    );
  });
