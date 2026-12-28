import { renderWithWorkflow as render } from "@/test-utils/render-with-workflow";
import { expect, spyOn } from "bun:test";
import { CODEX_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import {
  SPEED_RESET_TO_STANDARD_DESCRIPTION,
  SPEED_RESET_TO_STANDARD_NOTICE,
} from "@openducktor/frontend-core/sessions/model-selection/model-picker-presentation";
import type { RuntimeModelCatalogQueryResource } from "@openducktor/frontend-core/queries/use-runtime-model-catalogs";
import { fireEvent, screen } from "@testing-library/react";
import { act, type ReactElement } from "react";
import { toast } from "sonner";

/** The loaded resource of a catalog on the default profile of its runtime. */
export const loadedCatalogResource = (
  catalog: AgentModelCatalog,
): RuntimeModelCatalogQueryResource => ({
  runtimeKind: catalog.runtime!.kind,
  runtimeProfileId: catalog.runtime!.kind,
  catalog,
  isLoading: false,
  unavailableReason: null,
  isEnabled: true,
  error: null,
  retry: async () => {},
});

/** One Codex model with a fast speed and one without. */
export const speedCodexCatalog: AgentModelCatalog = {
  runtime: CODEX_RUNTIME_DESCRIPTOR,
  models: [
    {
      id: "openai/gpt-5-fast",
      providerId: "openai",
      providerName: "OpenAI",
      modelId: "gpt-5-fast",
      modelName: "GPT-5 Fast",
      variants: ["high"],
      speedLevels: [{ id: "priority", label: "Fast" }],
    },
    {
      id: "openai/gpt-5-plain",
      providerId: "openai",
      providerName: "OpenAI",
      modelId: "gpt-5-plain",
      modelName: "GPT-5 Plain",
      variants: ["high"],
      speedLevels: [],
    },
  ],
  defaultModelsByProvider: {},
};

/** The saved default of the fast model, with its fast speed. */
export const fastModelDefault = {
  runtimeKind: "codex",
  providerId: "openai",
  modelId: "gpt-5-fast",
  variant: "high",
  profileId: "",
  speed: "priority",
} as const;

/** Changes the fast model of `element` to the plain one, and expects the notice of the lost speed. */
export const expectSpeedResetNotice = async (element: ReactElement): Promise<void> => {
  const infoSpy = spyOn(toast, "info").mockImplementation(() => "");
  try {
    render(element);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Select model, Codex, GPT-5 Fast/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Select GPT-5 Plain model" }));
    });
    expect(infoSpy).toHaveBeenCalledWith(SPEED_RESET_TO_STANDARD_NOTICE, {
      description: SPEED_RESET_TO_STANDARD_DESCRIPTION,
    });
  } finally {
    infoSpy.mockRestore();
  }
};
