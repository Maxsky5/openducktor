import type { AgentRuntimePreviewModelsInput } from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import type { Effect } from "effect";
import type { HostError } from "../effect/host-errors";

export type ModelCatalogPreviewReader = (
  input: AgentRuntimePreviewModelsInput,
) => Effect.Effect<AgentModelCatalog, HostError>;
