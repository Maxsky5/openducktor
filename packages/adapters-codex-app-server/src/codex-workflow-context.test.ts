import { expect, test } from "bun:test";
import {
  deferredToolReminder,
  formatPromptModelMention,
  MODEL_DELEGATION_GUIDANCE,
} from "@openducktor/contracts";
import { codexWorkflowContext, codexTurnContext } from "./codex-workflow-context";

test("preserves a full Unicode workflow prompt within native fragment limits across revisions", () => {
  const prompt = "Rules α🙂漢\n".repeat(1500);
  const context = codexWorkflowContext(prompt);
  const ordered = Object.keys(context)
    .sort()
    .map((key) => context[key]!);
  expect(
    ordered.every(
      (entry) => entry.kind === "application" && Buffer.byteLength(entry.value, "utf8") <= 4000,
    ),
  ).toBe(true);
  expect(ordered.map((entry) => entry.value.slice(entry.value.indexOf("\n") + 1)).join("")).toBe(
    prompt,
  );
  const shorter = codexWorkflowContext("Updated task");
  expect(Object.keys(shorter).some((key) => key in context)).toBe(false);
  expect(Object.values(shorter)[0]?.value).toContain("part 1 of 1");
});

test("repository turns name deferred tools only when the shared instructions do not already cover them", () => {
  const scope = { kind: "repository", workspaceId: "demo" } as const;
  const plain = codexTurnContext(deferredToolReminder(scope, "Review"), undefined, false);
  expect(plain?.["openducktor-delegation"]?.value).toContain("odt_list_subagent_models");
  const mention = formatPromptModelMention({
    runtimeKind: "codex",
    runtimeProfileId: "codex",
    providerId: "p",
    modelId: "a",
    efforts: [],
  });
  const guided = codexTurnContext(
    deferredToolReminder(scope, mention),
    "Repo rules.\n" + MODEL_DELEGATION_GUIDANCE,
    false,
  );
  expect(guided).not.toHaveProperty("openducktor-delegation");
  expect(Object.values(guided ?? {})[0]?.value).toContain(MODEL_DELEGATION_GUIDANCE);
});

test("a turn names the Routine tools only when the user speaks of a Routine", () => {
  const scope = { kind: "repository", workspaceId: "demo" } as const;
  expect(deferredToolReminder(scope, "Review the routing")).not.toContain("odt_list_routines");
  expect(deferredToolReminder(scope, "Pause ma routine du matin")).toContain("odt_list_routines");
});
