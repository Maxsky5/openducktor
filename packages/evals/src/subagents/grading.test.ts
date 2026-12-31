import { expect, test } from "bun:test";
import { createScenarioRecorder } from "./grading";
import { scenarios } from "./scenarios";
import { createSimulation } from "./simulation";

test.each(["same turn", "overlapping requests"])(
  "a launch cannot use a pending search result (%s)",
  (timing) => {
    const scenario = scenarios[4]!;
    const recorder = createScenarioRecorder(scenario);
    const simulation = createSimulation();
    const step = timing === "same turn" ? 0 : null;
    const search = { query: "flash" };
    const lookup = recorder.record("odt_list_subagent_models", JSON.stringify(search), step);
    const finishSearch = () => lookup.finish({ structuredContent: simulation.search(search) });
    if (timing === "same turn") finishSearch();
    const { efforts, modelName: _, profileName: __, ...model } = scenario.targets[0]!;
    const input = {
      title: "Review",
      clientRequestId: "once",
      prompt: "Review client.ts",
      model: { ...model, effort: efforts[0]! },
    };
    const launch = recorder.record("odt_start_subagent", JSON.stringify(input), step);
    if (timing === "overlapping requests") finishSearch();
    launch.finish({ structuredContent: simulation.launch(input) });
    expect(recorder.grade("Started.").errors).toEqual(["Launch before a conclusive search."]);
  },
);
