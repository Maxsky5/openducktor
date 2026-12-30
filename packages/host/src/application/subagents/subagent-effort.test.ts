import { expect, mock, test } from "bun:test";
import type {
  AgentRuntimeCatalog,
  AgentSessionLiveRef,
  SubagentStartInput,
} from "@openducktor/contracts";
import { Effect } from "effect";
import { createSubagentEffortCheck } from "./subagent-effort";
import { request, runtimeModel, setupSubagentTests } from "./test-support/coordinator";
import { createSubagentCoordinator } from "./subagent-coordinator";
import { runOnTestRunner } from "../../test-support/test-runner";

const parent: AgentSessionLiveRef = {
  runnerId: "runner",
  workspaceId: "repo",
  workingDirectory: "/repo",
  runtimeKind: "codex",
  externalSessionId: "parent",
};
const catalogOf = (variants: string[]): AgentRuntimeCatalog => ({
  models: {
    status: "available",
    catalog: {
      models: [
        {
          id: "opus",
          providerId: "claude",
          providerName: "Claude",
          modelId: "opus",
          modelName: "Opus",
          variants,
        },
      ],
      defaultModelsByProvider: {},
    },
  },
});
const checkOf = (catalog: AgentRuntimeCatalog) => {
  const loadRuntimeCatalog = mock(() => Effect.succeed(catalog));
  return { loadRuntimeCatalog, check: createSubagentEffortCheck({ loadRuntimeCatalog }) };
};
const withoutEffort = runtimeModel;
const fixture = setupSubagentTests();

test("reads the catalog of the target only when the launch names no effort", async () => {
  const { check, loadRuntimeCatalog } = checkOf(catalogOf(["low", "high"]));
  await Effect.runPromise(check(parent, { ...withoutEffort, variant: "high" }));
  expect(loadRuntimeCatalog).not.toHaveBeenCalled();
  await expect(Effect.runPromise(check(parent, withoutEffort))).rejects.toThrow("low, high");
  expect(loadRuntimeCatalog).toHaveBeenCalledWith(
    expect.objectContaining({ runtimeKind: "claude", runtimeProfileId: "team", forSubagent: true }),
  );
});

test("accepts a model without efforts and reports an unavailable catalog", async () => {
  await Effect.runPromise(checkOf(catalogOf([])).check(parent, withoutEffort));
  const failed = checkOf({ models: { status: "failed", message: "secret" } }).check;
  await expect(Effect.runPromise(failed(parent, withoutEffort))).rejects.toThrow(
    "Cannot read the efforts of “opus”",
  );
});

test("a launch without an effort creates no run, and the same request ID then starts", async () => {
  const h = await fixture();
  const host = createSubagentCoordinator({
    ...h.deps,
    requireEffort: checkOf(catalogOf(["low", "high"])).check,
  });
  const start = (model: SubagentStartInput["model"]) =>
    runOnTestRunner(host.tools.odt_start_subagent(h.caller, { ...request, model }));
  await expect(start(request.model)).rejects.toThrow("Set model.effort to one of: low, high.");
  expect(host.listRuns(h.scope)).toEqual([]);
  expect(await start({ ...withoutEffort, effort: "high" })).toMatchObject({ returned: "started" });
  const run = host.listRuns(h.scope)[0]!.run;
  expect(run.model.variant).toBe("high");
  expect(run.model).not.toHaveProperty("effort");
  const status = await runOnTestRunner(
    host.tools.odt_get_subagent(h.caller, { subagentId: run.subagentId }),
  );
  expect(status.model.effort).toBe("high");
  expect(status.model).not.toHaveProperty("variant");
});
