import { describe, expect, test } from "bun:test";
import { requireCodexWorkflowDesignerModelReview } from "./codex-workflow-designer-review";

const requirementsClient = (requiredOnModels: string[]) => ({
  configRequirementsRead: async () => ({
    requirements: { autoReview: { requiredOnModels } },
  }),
});

const reviewOutcome = async (model: string): Promise<"refused" | "allowed"> => {
  try {
    // SAFETY: The check reads only `requirements.autoReview.requiredOnModels`.
    await requireCodexWorkflowDesignerModelReview(
      requirementsClient(["gpt-protected"]) as never,
      model,
    );
    return "allowed";
  } catch {
    return "refused";
  }
};

describe("requireCodexWorkflowDesignerModelReview", () => {
  test.each([
    ["an exact slug", "gpt-protected", "refused"],
    ["a slug after one provider namespace", "openai/gpt-protected", "refused"],
    ["another slug", "gpt-open", "allowed"],
    ["a slug after two namespaces", "a/openai/gpt-protected", "allowed"],
    ["a namespace with other characters", "open.ai/gpt-protected", "allowed"],
    ["an empty namespace", "/gpt-protected", "allowed"],
  ])("matches %s like Codex auto_review.required_on_models", async (_label, model, outcome) => {
    expect(await reviewOutcome(model)).toBe(outcome);
  });
});
