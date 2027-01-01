import type { AgentRuntimeCatalog, AgentRuntimePreviewModelsInput } from "@openducktor/contracts";
import { Effect } from "effect";
import { applyModelPreferences, type ReadModelPreferences } from "./runtime-model-selection";
import { errorMessage } from "../../effect/host-errors";
import type { GitPort } from "../../ports/git-port";
import type { ModelCatalogPreviewReader } from "../../ports/model-catalog-preview-port";
import { runtimeQueryError, type RuntimeQueryError } from "../../ports/runtime-query-error";
import type { RuntimeDefinitionsService } from "./runtime-definitions-service";
import { resolveRepoPath, resolveRuntimeDescriptor } from "./runtime-request-resolution";

export const createModelCatalogPreviewService =
  ({
    gitPort,
    runtimeDefinitionsService,
    readModels,
    readModelPreferences,
    homeDirectory,
  }: {
    /** The folder of a preview without a repository. */
    homeDirectory: () => string;
    gitPort: Pick<GitPort, "canonicalizePath" | "isGitRepository">;
    runtimeDefinitionsService: RuntimeDefinitionsService;
    readModels: ModelCatalogPreviewReader;
    readModelPreferences: ReadModelPreferences;
  }): ((
    input: AgentRuntimePreviewModelsInput,
  ) => Effect.Effect<AgentRuntimeCatalog, RuntimeQueryError>) =>
  (input) =>
    Effect.gen(function* () {
      const folder =
        input.repoPath === undefined
          ? gitPort.canonicalizePath(homeDirectory())
          : resolveRepoPath(gitPort, input.repoPath);
      const repoPath = yield* folder.pipe(
        Effect.mapError((cause) =>
          runtimeQueryError(
            "agent_runtime_preview_models",
            input,
            "scope_mismatch",
            cause.message,
            cause,
          ),
        ),
      );
      const runtime = yield* resolveRuntimeDescriptor(
        runtimeDefinitionsService,
        input.runtimeKind,
      ).pipe(
        Effect.mapError((cause) =>
          runtimeQueryError(
            "agent_runtime_preview_models",
            input,
            "runtime_unavailable",
            cause.message,
            cause,
          ),
        ),
      );
      const request: Parameters<ModelCatalogPreviewReader>[0] = {
        runnerId: input.runnerId,
        repoPath,
        runtimeKind: input.runtimeKind,
      };
      if (input.runtimeProfileId) {
        request.runtimeProfileId = input.runtimeProfileId;
      }
      const catalog = yield* readModels(request).pipe(
        Effect.mapError((cause) =>
          runtimeQueryError(
            "agent_runtime_preview_models",
            request,
            cause._tag === "HostResourceError" && cause.resource === "agent_runtime"
              ? "runtime_unavailable"
              : "request_failed",
            errorMessage(cause),
            cause,
          ),
        ),
      );
      if (catalog.runtime?.kind !== input.runtimeKind) {
        return yield* runtimeQueryError(
          "agent_runtime_preview_models",
          request,
          "invalid_runtime_response",
          "The model catalog belongs to a different runtime. Reload the model list.",
        );
      }
      return yield* applyModelPreferences(
        readModelPreferences,
        "agent_runtime_preview_models",
        input,
        { runtime, models: { status: "available", catalog } },
      );
    });
