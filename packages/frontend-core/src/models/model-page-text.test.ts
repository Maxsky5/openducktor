import { expect, test } from "bun:test";
import type { ModelListGroup } from "./model-list";
import { modelGroupLabel, onlyOnText } from "./model-page-text";

test("names every runner that has a model", () => {
  const name = (runnerId: string) => runnerId.toUpperCase();
  expect(onlyOnText(["a"], name)).toBe("Only on A");
  expect(onlyOnText(["a", "b", "c"], name)).toBe("Only on A, B, and C");
});

test("a provider shows its runtime once", () => {
  const group = (key: string, providerName: string): ModelListGroup => ({
    key,
    runtimeKind: "opencode",
    runtimeLabel: "OpenCode",
    providerId: key,
    providerName,
    rows: [],
    onlyOn: null,
    isLoading: false,
  });
  const [go, openai] = [group("go", "OpenCode Go"), group("openai", "OpenAI")];
  expect(modelGroupLabel(go, [go, openai])).toBe("OpenCode Go");
  expect(modelGroupLabel(openai, [go, openai])).toBe("OpenCode · OpenAI");
  expect(modelGroupLabel(openai, [openai])).toBe("OpenCode");
});
