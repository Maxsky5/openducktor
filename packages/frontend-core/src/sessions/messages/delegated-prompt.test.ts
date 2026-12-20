import { expect, test } from "bun:test";
import { formatModelMention } from "@openducktor/contracts";
import { buildUserMessageContent, readUserMessageText } from "./agent-chat-user-message-content";
import { displayDelegatedPrompt } from "./delegated-prompt";

const parent = {
  runtimeKind: "opencode" as const,
  runtimeProfileId: "team",
  providerId: "openai",
  modelId: "gpt-6-luna",
};
const codex = { runtimeKind: "codex" as const, providerId: "codex", modelId: "gpt-6-luna" };

test("nested assignments read as model mentions and keep the original message text", () => {
  const prompt =
    'Use these exact values: {"runtimeKind":"opencode","providerId":"opencode-go","modelId":"deepseek-v4.1-flash"}. Then write five words.';
  const message = {
    id: "assignment",
    role: "user" as const,
    content: prompt,
    timestamp: "2026-03-01T10:00:00Z",
    meta: {
      kind: "user" as const,
      state: "read" as const,
      delegatedRun: {
        model: { ...codex, runtimeProfileId: "codex" },
        runId: "one",
        subagentId: "outer",
        title: "Snowfall",
        status: "active" as const,
        startedAt: "2026-03-01T10:00:00Z",
        waitingFor: [],
        pendingInput: [],
      },
    },
  };
  expect(buildUserMessageContent(message, null, true).nodes).toMatchObject([
    { kind: "text", text: "Use these exact values: " },
    {
      kind: "model",
      target: {
        runtimeKind: "opencode",
        runtimeProfileId: "opencode",
        providerId: "opencode-go",
        modelId: "deepseek-v4.1-flash",
      },
    },
    { kind: "text", text: ". Then write five words." },
  ]);
  expect(readUserMessageText(message)).toBe(prompt);
  expect(
    buildUserMessageContent({ ...message, meta: { kind: "user", state: "read" } }).nodes,
  ).toMatchObject([{ kind: "text", text: prompt }]);
});

test("explicit model objects use the same profile rules as a launch and preserve mention order", () => {
  const other = { ...parent, runtimeProfileId: "other" };
  const inherited = '{"providerId":"openai", "modelId":"gpt-6-luna","runtimeKind":"opencode"}';
  const source = [
    inherited,
    JSON.stringify(other),
    JSON.stringify(codex),
    formatModelMention(parent),
  ];
  expect(displayDelegatedPrompt(source.join("\n"), parent)).toBe(
    [parent, other, { ...codex, runtimeProfileId: "codex" }, parent]
      .map(formatModelMention)
      .join("\n"),
  );
});

test("a parent can paste a formatted model selection after the mention prefix", () => {
  const prompt = `Ask model: ${JSON.stringify(parent, null, 2)} for a review`;
  expect(displayDelegatedPrompt(prompt, parent)).toBe(
    `Ask ${formatModelMention(parent)} for a review`,
  );
});

test("unrelated JSON, incomplete objects, and extra fields stay literal", () => {
  const prompt = [
    '{"modelId":"words"}',
    '{"runtimeKind":"unknown","providerId":"aa","modelId":"bb"}',
    JSON.stringify({ config: codex }),
    JSON.stringify([codex]),
    JSON.stringify(["literal", codex, false]),
    JSON.stringify({ model: codex, description: "example" }),
    JSON.stringify({ ...codex, instructions: "keep me" }),
    '{"runtimeKind":"codex","providerId":',
  ].join("\n");
  expect(displayDelegatedPrompt(prompt, parent)).toBe(prompt);
});
