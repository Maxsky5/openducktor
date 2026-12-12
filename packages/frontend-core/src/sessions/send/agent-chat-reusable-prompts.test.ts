import { describe, expect, test } from "bun:test";
import { parseMessageContextText } from "@openducktor/contracts";
import {
  createFileReferenceSegment,
  createPullRequestReferenceSegment,
  createSlashCommandSegment,
  createTextSegment,
} from "../../drafts/agent-chat-composer-draft";
import {
  resolveReusablePromptDraftToUserMessageParts,
  toReusablePromptSlashCommand,
} from "./agent-chat-reusable-prompts";

const PROMPT = {
  id: "prompt-1",
  name: "review",
  description: "Review context",
  content: "Review this:\n$ARGUMENTS\nAgain: $ARGUMENTS",
};

const REUSABLE_PROMPT_COMMAND = toReusablePromptSlashCommand(PROMPT);

describe("agent chat reusable prompts", () => {
  test.each([
    ["compact", "/compact is a reserved system slash command."],
    ["Goal", "/goal is a reserved system slash command."],
  ])("refuses a saved prompt named %s before it expands", (name, message) => {
    const prompt = { ...PROMPT, name };
    expect(() =>
      resolveReusablePromptDraftToUserMessageParts(
        {
          segments: [
            createSlashCommandSegment(toReusablePromptSlashCommand(prompt), "slash"),
            createTextSegment(" ship it", "after"),
          ],
          attachments: [],
        },
        [prompt],
      ),
    ).toThrow(message);
  });

  test("keeps the sender of an edited agent message that holds a reusable prompt", () => {
    const sender = {
      kind: "session" as const,
      sessionId: "chat:c-1",
      link: "openducktor://session?workspace=ws-1&kind=workspace&session=c-1",
      displayName: "Planner",
    };
    const parts = resolveReusablePromptDraftToUserMessageParts(
      {
        segments: [
          createSlashCommandSegment(REUSABLE_PROMPT_COMMAND, "slash"),
          createTextSegment(" src/foo.ts", "after"),
        ],
        attachments: [],
        sender,
      },
      [PROMPT],
    );
    const text = parts?.map((part) => (part.kind === "text" ? part.text : "")).join("") ?? "";
    expect(parseMessageContextText(text).sender).toEqual(sender);
  });

  test("expands every arguments placeholder", () => {
    const parts = resolveReusablePromptDraftToUserMessageParts(
      {
        segments: [
          createTextSegment("", "before"),
          createSlashCommandSegment(REUSABLE_PROMPT_COMMAND, "slash"),
          createTextSegment(" src/foo.ts ", "after"),
        ],
        attachments: [],
      },
      [PROMPT],
    );

    expect(parts).toEqual([{ kind: "text", text: "Review this:\nsrc/foo.ts\nAgain: src/foo.ts" }]);
  });

  test("appends arguments when no placeholder is present", () => {
    const promptWithoutPlaceholder = { ...PROMPT, content: "Review this carefully." };
    const parts = resolveReusablePromptDraftToUserMessageParts(
      {
        segments: [
          createTextSegment("", "before"),
          createSlashCommandSegment(
            toReusablePromptSlashCommand(promptWithoutPlaceholder),
            "slash",
          ),
          createTextSegment(" src/foo.ts ", "after"),
        ],
        attachments: [],
      },
      [promptWithoutPlaceholder],
    );

    expect(parts).toEqual([{ kind: "text", text: "Review this carefully.\nsrc/foo.ts" }]);
  });

  test("spaces a pull request chip from the words next to it, as a usual message does", () => {
    const parts = resolveReusablePromptDraftToUserMessageParts(
      {
        segments: [
          createSlashCommandSegment(REUSABLE_PROMPT_COMMAND, "slash"),
          createTextSegment(" fix", "before-pr"),
          createPullRequestReferenceSegment(
            { number: 42, title: "Login", url: "https://github.com/acme/app/pull/42" },
            "pr",
          ),
          createTextSegment("now", "after-pr"),
        ],
        attachments: [],
      },
      [PROMPT],
    );

    const argument = "fix [PR #42: Login](https://github.com/acme/app/pull/42) now";
    expect(parts).toEqual([
      { kind: "text", text: `Review this:\n${argument}\nAgain: ${argument}` },
    ]);
  });

  test("rejects file references in reusable prompt drafts", () => {
    expect(() =>
      resolveReusablePromptDraftToUserMessageParts(
        {
          segments: [
            createTextSegment("", "before"),
            createSlashCommandSegment(REUSABLE_PROMPT_COMMAND, "slash"),
            createFileReferenceSegment(
              { id: "file", path: "src/foo.ts", name: "foo.ts", kind: "code" },
              "file",
            ),
            createTextSegment("", "after"),
          ],
          attachments: [],
        },
        [PROMPT],
      ),
    ).toThrow("Remove file references before sending a reusable prompt slash command.");
  });

  test("rejects multiple slash commands with a clear message", () => {
    expect(() =>
      resolveReusablePromptDraftToUserMessageParts(
        {
          segments: [
            createSlashCommandSegment(REUSABLE_PROMPT_COMMAND, "slash"),
            createSlashCommandSegment(
              { id: "compact", trigger: "compact", title: "compact", hints: [] },
              "other-slash",
            ),
          ],
          attachments: [],
        },
        [PROMPT],
      ),
    ).toThrow("Reusable prompt messages must contain exactly one slash command.");
  });

  test("rejects placeholder-only prompts when arguments are empty", () => {
    const placeholderOnlyPrompt = { ...PROMPT, content: "$ARGUMENTS" };

    expect(() =>
      resolveReusablePromptDraftToUserMessageParts(
        {
          segments: [
            createTextSegment("", "before"),
            createSlashCommandSegment(toReusablePromptSlashCommand(placeholderOnlyPrompt), "slash"),
            createTextSegment("   ", "after"),
          ],
          attachments: [],
        },
        [placeholderOnlyPrompt],
      ),
    ).toThrow("Reusable prompt produced an empty message");
  });
});
