import { describe, expect, test } from "bun:test";
import { CODEX_RUNTIME_DESCRIPTOR, OPENCODE_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import {
  ensureDraftAgentDefault,
  resolveRepoAgentDefaultRuntimeKind,
} from "@/components/features/repository/model-defaults/model-defaults-model";
import { updateRepoDefaultModel } from "./settings-modal-model";

describe("settings-modal-model", () => {
  test("normalizes null defaults to empty values", () => {
    expect(ensureDraftAgentDefault(null)).toEqual({
      providerId: "",
      modelId: "",
      variant: "",
      profileId: "",
    });
  });

  test("updates the repository default model immutably", () => {
    const next = updateRepoDefaultModel(
      {
        runtimeKind: "opencode",
        providerId: "openai",
        modelId: "gpt-5",
        variant: "",
        profileId: "",
      },
      "profileId",
      "builder",
    );

    expect(next).toEqual({
      runtimeKind: "opencode",
      providerId: "openai",
      modelId: "gpt-5",
      variant: "",
      profileId: "builder",
    });
  });

  test("skips the repository default model update when no runtime kind exists", () => {
    expect(
      updateRepoDefaultModel({ providerId: "openai", modelId: "gpt-5" }, "profileId", "builder"),
    ).toBeNull();
  });

  test("resolves inherited role runtime kinds from the repo default runtime", () => {
    expect(
      resolveRepoAgentDefaultRuntimeKind({
        selectedRepoConfig: {
          agentDefaults: {},
          defaultModel: {
            runtimeKind: "opencode",
            providerId: "openai",
            modelId: "gpt-5",
            variant: "",
            profileId: "",
          },
        },
        runtimeDefinitions: [CODEX_RUNTIME_DESCRIPTOR, OPENCODE_RUNTIME_DESCRIPTOR],
        role: "spec",
      }),
    ).toBe("opencode");
  });
});
