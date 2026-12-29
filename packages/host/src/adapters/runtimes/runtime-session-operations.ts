import {
  type RuntimeInstanceSummary,
  type RuntimeKind,
  type RuntimeRoute,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { HostValidationError } from "../../effect/host-errors";
import type { CodexAppServerPort } from "../../ports/codex-app-server-port";
import type { RuntimeRegistryError, RuntimeSessionTarget } from "../../ports/runtime-registry-port";
import { probeCodexSessionStatus } from "../codex/codex-session-status-probe";
import { stopCodexSession } from "../codex/codex-session-stop";
import type { CodexDirectoryMatcher } from "../codex/codex-directory-identity";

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
  claudeAgentSdk: RuntimeSessionOperations;
  antigravity: RuntimeSessionOperations;
};

const createCodexSessionOperations = (
  codexAppServer: Pick<CodexAppServerPort, "request">,
  directoriesMatch: CodexDirectoryMatcher,
): RuntimeSessionOperations => ({
  stopSession(input, runtime) {
    return Effect.gen(function* () {
      const runtimeId = yield* requireStdioRuntimeId(runtime.runtimeRoute);
      yield* stopCodexSession({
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
      const runtimeId = yield* requireStdioRuntimeId(runtime.runtimeRoute);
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
    claude: claudeAgentSdk,
    antigravity,
  }) satisfies RuntimeSessionOperationsByKind;

const requireStdioRuntimeId = (runtimeRoute: RuntimeRoute) =>
  runtimeRoute.type === "stdio"
    ? Effect.succeed(runtimeRoute.identity)
    : Effect.fail(
        new HostValidationError({
          field: "runtimeRoute",
          message: "Codex app-server operations require a stdio runtime route.",
          details: { runtimeRouteType: runtimeRoute.type },
        }),
      );
