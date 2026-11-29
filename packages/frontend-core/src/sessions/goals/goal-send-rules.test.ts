import { describe, expect, test } from "bun:test";
import {
  type AgentChatComposerDraft,
  createTextSegment,
} from "../../drafts/agent-chat-composer-draft";
import { promoteTypedGoalCommand } from "./goal-send-rules";

const typed = (text: string): AgentChatComposerDraft => ({ segments: [createTextSegment(text)] });

describe("promoteTypedGoalCommand", () => {
  test("turns a typed /goal into the system command", () => {
    const draft = promoteTypedGoalCommand(typed("/goal Ship the feature"));

    expect(draft.segments).toMatchObject([
      { kind: "slash_command", command: { id: "system:goal" } },
      { kind: "text", text: "Ship the feature" },
    ]);
  });

  test("keeps the text where the word only starts with goal", () => {
    const other = typed("/goals Ship");
    expect(promoteTypedGoalCommand(other)).toBe(other);
  });
});
