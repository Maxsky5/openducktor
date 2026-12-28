import { describe, expect, test } from "bun:test";
import { OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import {
  extractLatestSessionContextUsage,
  indexModelDescriptorsByProviderAndModel,
} from "./context-usage-resolution";

const CATALOG: AgentModelCatalog = {
  runtime: OPENCODE_RUNTIME_DESCRIPTOR,
  models: [
    {
      id: "openai/gpt-5",
      providerId: "openai",
      providerName: "OpenAI",
      modelId: "gpt-5",
      modelName: "GPT-5",
      variants: ["default", "high"],
      contextWindow: 200_000,
      outputLimit: 8_192,
    },
  ],
  defaultModelsByProvider: { openai: "gpt-5" },
  profiles: [],
};

describe("context-usage-resolution", () => {
  test("uses the latest host-owned live context usage", () => {
    expect(
      extractLatestSessionContextUsage({
        liveContextUsage: {
          totalTokens: 44,
          contextWindow: 150_000,
          outputLimit: 4_096,
        },
        modelDescriptorByKey: indexModelDescriptorsByProviderAndModel(CATALOG),
      }),
    ).toEqual({ totalTokens: 44, contextWindow: 150_000, outputLimit: 4_096 });
  });
});
