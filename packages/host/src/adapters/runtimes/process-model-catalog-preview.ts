import type { ModelCatalogPreviewReader } from "../../ports/model-catalog-preview-port";
import type { RuntimeProfileLaunchResolver } from "../../ports/runtime-profile-launch-port";
import type { ToolDiscoveryPort } from "../../ports/tool-discovery-port";
import { createAntigravityModelCatalogPreview } from "../antigravity/antigravity-model-catalog-preview";
import { createClaudeModelCatalogPreview } from "../claude/claude-model-catalog-preview";
import { createCodexModelCatalogPreview } from "../codex/codex-model-catalog-preview";
import { createOpenCodeModelCatalogPreview } from "../opencode/opencode-model-catalog-preview";

export const createNodeModelCatalogPreview = ({
  toolDiscovery,
  runtimeProfileService,
  clientVersion,
}: {
  toolDiscovery: ToolDiscoveryPort;
  runtimeProfileService: Pick<RuntimeProfileLaunchResolver, "resolveLaunchSettingsById">;
  clientVersion: string;
}): ModelCatalogPreviewReader => {
  const baseOptions = { toolDiscovery, runtimeProfileService };
  const readClaude = createClaudeModelCatalogPreview(baseOptions);
  const readCodex = createCodexModelCatalogPreview({
    ...baseOptions,
    clientVersion,
  });
  const readOpenCode = createOpenCodeModelCatalogPreview(baseOptions);
  const readAntigravity = createAntigravityModelCatalogPreview(baseOptions);
  return ({ repoPath, runtimeKind, runtimeProfileId }) => {
    switch (runtimeKind) {
      case "claude":
        return readClaude(repoPath, runtimeProfileId);
      case "codex":
        return readCodex(repoPath, runtimeProfileId);
      case "opencode":
        return readOpenCode(repoPath, runtimeProfileId);
      case "antigravity":
        return readAntigravity(repoPath, runtimeProfileId);
    }
  };
};
