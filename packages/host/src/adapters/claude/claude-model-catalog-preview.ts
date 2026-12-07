import { query } from "@anthropic-ai/claude-agent-sdk";
import type { RuntimeProfileId } from "@openducktor/contracts";
import { Effect } from "effect";
import { redactError } from "../../domain/runtimes/secret-redaction";
import { toHostOperationError } from "../../effect/host-errors";
import type { RuntimeProfileLaunchResolver } from "../../ports/runtime-profile-launch-port";
import type { ToolDiscoveryPort } from "../../ports/tool-discovery-port";
import { resolveRuntimePreviewLaunch } from "../runtimes/runtime-preview-launch";
import { loadClaudeModelCatalog } from "./claude-agent-sdk-catalog";

export const createClaudeModelCatalogPreview =
  ({
    toolDiscovery,
    runtimeProfileService,
  }: {
    toolDiscovery: ToolDiscoveryPort;
    runtimeProfileService: Pick<RuntimeProfileLaunchResolver, "resolveLaunchSettingsById">;
  }) =>
  (repoPath: string, runtimeProfileId?: RuntimeProfileId) =>
    Effect.gen(function* () {
      const preview = yield* resolveRuntimePreviewLaunch({
        kind: "claude",
        runtimeProfileId,
        runtimeProfileService,
        toolDiscovery,
      });
      return yield* Effect.tryPromise({
        try: () =>
          loadClaudeModelCatalog(repoPath, preview.env, preview.executablePath, query, {
            profileArguments: preview.arguments,
            redact: preview.redact,
            profileLabel: preview.profileLabel,
            loginFolder: preview.loginFolder,
          }),
        catch: (cause) =>
          toHostOperationError(
            redactError(cause, preview.redact),
            "claudeModelCatalogPreview.read",
          ),
      });
    });
