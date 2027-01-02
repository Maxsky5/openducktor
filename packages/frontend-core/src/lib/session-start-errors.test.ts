import { describe, expect, test } from "bun:test";
import {
  missingSessionDefaultModelError,
  unavailableSessionDefaultCatalogError,
  unavailableSessionDefaultModelError,
} from "./session-start-errors";

describe("session start errors", () => {
  test("names the role and the settings location for a missing default model", () => {
    expect(missingSessionDefaultModelError("Builder")).toBe(
      "No default model applies to the Builder session. Set a Builder model or a default model in Settings > Models or Settings > Repositories > Agents.",
    );
  });

  test("names the role and runtime for an unavailable default model", () => {
    expect(unavailableSessionDefaultModelError({ role: "QA", runtimeKind: "codex" })).toBe(
      "The default model of the QA session is not available for runtime codex. Update it in Settings > Models or Settings > Repositories > Agents.",
    );
  });

  test("names the role, runtime, cause, and settings location for an unloadable catalog", () => {
    expect(
      unavailableSessionDefaultCatalogError({
        role: "Builder",
        runtimeKind: "codex",
        causeDetail: "Cannot resolve the selected runtime. Start it from the runtime controls.",
      }),
    ).toBe(
      "The default model of the Builder session for runtime codex could not load. Cannot resolve the selected runtime. Start it from the runtime controls. Update the default in Settings > Models or Settings > Repositories > Agents.",
    );
  });

  test("omits the cause detail when the cause has no message", () => {
    expect(
      unavailableSessionDefaultCatalogError({
        role: "QA",
        runtimeKind: "opencode",
        causeDetail: "   ",
      }),
    ).toBe(
      "The default model of the QA session for runtime opencode could not load. Update the default in Settings > Models or Settings > Repositories > Agents.",
    );
  });
});
