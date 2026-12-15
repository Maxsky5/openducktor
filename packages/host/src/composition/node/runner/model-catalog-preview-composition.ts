import type { GitPort } from "../../../ports/git-port";
import type { RuntimeDefinitionsService } from "../../../application/runtimes/runtime-definitions-service";
import type { RuntimeProfileService } from "../../../application/runtimes/runtime-profile-service";
import { readModelPreferences } from "../../../application/runtimes/runtime-model-selection";
import { createModelCatalogPreviewService } from "../../../application/runtimes/model-catalog-preview-service";
import { createNodeModelCatalogPreview } from "../../../adapters/runtimes/process-model-catalog-preview";
import type { NodeHostDefaultPorts } from "./node-machine-ports";
import { guardModelCatalogPreview } from "../shared/user-path-guards";

export const createModelCatalogPreviewComposition = (
  {
    toolDiscovery,
    userEnvironment,
  }: Pick<NodeHostDefaultPorts, "toolDiscovery" | "userEnvironment">,
  gitPort: GitPort,
  runtimeDefinitionsService: RuntimeDefinitionsService,
  clientVersion: string,
  runtimeProfileService: Pick<
    RuntimeProfileService,
    "resolveLaunchSettingsById" | "requireProfileForKind"
  >,
) =>
  createModelCatalogPreviewService({
    readModelPreferences: readModelPreferences(runtimeProfileService),
    gitPort,
    runtimeDefinitionsService,
    readModels: guardModelCatalogPreview(
      createNodeModelCatalogPreview({ toolDiscovery, clientVersion, runtimeProfileService }),
      userEnvironment,
    ),
  });
