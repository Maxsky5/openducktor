import { expect, test } from "bun:test";
import { selectModel, selectProfile } from "./profiles";

test("selects only the requested active profile of that runtime", () => {
  const profiles = [
    { runtimeKind: "codex", id: "codex", enabled: false },
    { runtimeKind: "codex", id: "work", enabled: true },
  ] as const;
  expect(selectProfile([...profiles], { profile: "work", runtime: "codex" })).toEqual(profiles[1]);
  expect(() => selectProfile([...profiles], { runtime: "codex" })).toThrow("No enabled profile");
  expect(() => selectProfile([...profiles], { runtime: "claude", profile: "work" })).toThrow(
    "No enabled profile",
  );
});
test("requires a unique catalog model and validates the parent effort", () => {
  const models = [
    { providerId: "first", modelId: "same", variants: ["low"] },
    { providerId: "second", modelId: "same", variants: [] },
  ];
  expect(selectModel(models, "first/same", "low")).toBe(models[0]!);
  expect(selectModel(models, "second/same")).toBe(models[1]!);
  expect(() => selectModel(models, "same")).toThrow("ambiguous");
  expect(() => selectModel(models, "missing")).toThrow("unavailable");
  expect(() => selectModel(models, "first/same", "max")).toThrow("Choose low");
  expect(() => selectModel(models, "second/same", "low")).toThrow("Omit --effort");
});
