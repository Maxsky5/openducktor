import type { AgentRuntimePreviewModelsInput } from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";

/** `repoPath` is the canonical runner-local folder. The runtime reads it. */
export type ModelCatalogPreviewReader = (
  input: AgentRuntimePreviewModelsInput & { repoPath: string },
) => Effect.Effect<AgentModelCatalog, HostError>;
