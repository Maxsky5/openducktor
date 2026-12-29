import { describe, expect, test } from "bun:test";
import {
  addEvent,
  addState,
  builtinWorkflowDocument,
  newWorkflowDocument,
} from "@openducktor/workflows";
import { gettingStartedSteps } from "./getting-started";

const done = (steps: ReturnType<typeof gettingStartedSteps>) =>
  steps.filter((step) => step.done).map(({ id }) => id);

describe("getting started", () => {
  test("a blank workflow has every step left, and names the state to connect", () => {
    const steps = gettingStartedSteps(newWorkflowDocument("flow", "Flow").definition, 0);
    expect(done(steps)).toEqual([]);
    expect(steps[1]!.how).toContain("“Backlog”");
  });

  test("each edit checks its step", () => {
    let document = addState(newWorkflowDocument("flow", "Flow"), "Review").document;
    document = addEvent(document, "open", "review").document;
    document = addEvent(document, "review", "closed").document;
    expect(done(gettingStartedSteps(document.definition, 0))).toEqual(["columns", "connect"]);
  });

  test("the built-in workflow has every step done but the publication", () => {
    expect(done(gettingStartedSteps(builtinWorkflowDocument().definition, 0))).toEqual([
      "columns",
      "connect",
      "triggers",
      "agent",
    ]);
  });

  test("names the problems to fix while they block the publication", () => {
    const steps = gettingStartedSteps(newWorkflowDocument("flow", "Flow").definition, 2);
    expect(steps.at(-1)).toMatchObject({ id: "publish", title: "Fix 2 problems", done: false });
  });
});
