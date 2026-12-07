import { homedir } from "node:os";
import type { RuntimeProfileId } from "@openducktor/contracts";
import { Effect } from "effect";
import { redactError } from "../../domain/runtimes/secret-redaction";
import { toHostOperationError } from "../../effect/host-errors";
import type { RuntimeProfileLaunchResolver } from "../../ports/runtime-profile-launch-port";
import type { ToolDiscoveryPort } from "../../ports/tool-discovery-port";
import { withoutOpenDucktorMcpEnvironment } from "../mcp/openducktor-mcp-environment";
import { resolveRuntimePreviewLaunch } from "../runtimes/runtime-preview-launch";
import { readAntigravityModelCatalog } from "./antigravity-models";

/**
 * Reads the Antigravity models for a repository that is not a workspace yet. `agy models` needs no
 * session and no ACP process, and it connects no MCP bridge.
 */
export const createAntigravityModelCatalogPreview =
  ({
    toolDiscovery,
    runtimeProfileService,
  }: {
    toolDiscovery: ToolDiscoveryPort;
    runtimeProfileService: Pick<RuntimeProfileLaunchResolver, "resolveLaunchSettingsById">;
  }) =>
  (_repoPath: string, runtimeProfileId?: RuntimeProfileId) =>
    Effect.gen(function* () {
      const preview = yield* resolveRuntimePreviewLaunch({
        kind: "antigravity",
        runtimeProfileId,
        runtimeProfileService,
        toolDiscovery,
      });
      const env = withoutOpenDucktorMcpEnvironment(preview.env);
      return yield* Effect.tryPromise({
        try: () =>
          readAntigravityModelCatalog({
            executablePath: preview.executablePath,
            env,
            cwd: homedir(),
            redact: preview.redact,
          }),
        catch: (cause) =>
          toHostOperationError(
            redactError(cause, preview.redact),
            "antigravityModelCatalogPreview.read",
          ),
      });
    });
