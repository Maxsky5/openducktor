import { expect, mock, test } from "bun:test";
import { CODEX_RUNTIME_DESCRIPTOR } from "@openducktor/contracts";
import { createFavoriteStateFixture } from "@openducktor/frontend-core/test-support/favorite-state-fixture";
import { ModelSlotField } from "./model-slot-field";
import {
  expectSpeedResetNotice,
  fastModelDefault,
  loadedCatalogResource,
  speedCodexCatalog,
} from "./repository-model-defaults.test-support";

test("a model without the saved speed resets it and tells the user", async () => {
  const onChange = mock(() => {});
  await expectSpeedResetNotice(
    <ModelSlotField
      isLoading={false}
      sources={{
        runnerId: null,
        catalogResources: [loadedCatalogResource(speedCodexCatalog)],
        favoriteState: createFavoriteStateFixture(),
      }}
      runtimeDefinitions={[CODEX_RUNTIME_DESCRIPTOR]}
      slot={{ kind: "default" }}
      value={fastModelDefault}
      effective={null}
      readOnly={false}
      onChange={onChange}
    />,
  );
  expect(onChange).toHaveBeenCalledWith({
    runtimeKind: "codex",
    providerId: "openai",
    modelId: "gpt-5-plain",
    variant: "high",
    profileId: "",
  });
});
