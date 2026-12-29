import { describe, expect, test } from "bun:test";
import {
  GOAL_SLASH_COMMAND,
  MANUAL_SESSION_COMPACTION_SLASH_COMMAND,
} from "@openducktor/contracts";
import {
  type AgentChatComposerDraft,
  createComposerAttachment,
} from "../../drafts/agent-chat-composer-draft";
import {
  newSessionDraftBlockedReason,
  requireNewSessionCommandAllowed,
  requireSystemCommandSessionTarget,
} from "./system-slash-command-guard";

const GOALS = { available: true } as const;
const NO_GOALS = { available: false, reason: "Goals need Codex 0.166.0 or later." } as const;

const typed = (text: string): AgentChatComposerDraft => ({
  segments: [{ id: "t1", kind: "text", text }],
  attachments: [],
});

const pickedGoal = (argument: string): AgentChatComposerDraft => ({
  segments: [
    { id: "g1", kind: "slash_command", command: GOAL_SLASH_COMMAND },
    { id: "t1", kind: "text", text: argument },
  ],
  attachments: [],
});

describe("new session command rules", () => {
  test("starts a new session with a picked or typed /goal objective", () => {
    expect(newSessionDraftBlockedReason(pickedGoal(" finish tests"), GOALS)).toBeNull();
    expect(newSessionDraftBlockedReason(typed("/goal finish tests"), GOALS)).toBeNull();
    expect(() =>
      requireNewSessionCommandAllowed(
        [
          { kind: "slash_command", command: GOAL_SLASH_COMMAND },
          { kind: "text", text: "finish tests" },
        ],
        GOALS,
      ),
    ).not.toThrow();
  });

  test("gives the runtime reason when the runtime has no goals", () => {
    expect(newSessionDraftBlockedReason(typed("/goal finish tests"), NO_GOALS)).toBe(
      NO_GOALS.reason,
    );
    expect(newSessionDraftBlockedReason(pickedGoal("finish tests"), NO_GOALS)).toBe(
      NO_GOALS.reason,
    );
  });

  test("asks for an objective, or gives the runtime reason, for a bare /goal", () => {
    expect(newSessionDraftBlockedReason(typed("/goal"), GOALS)).toBe(
      "Add an objective after /goal.",
    );
    expect(newSessionDraftBlockedReason(typed("/goal "), NO_GOALS)).toBe(NO_GOALS.reason);
    expect(newSessionDraftBlockedReason(pickedGoal(""), NO_GOALS)).toBe(NO_GOALS.reason);
  });

  test("refuses goal actions that need an existing goal", () => {
    expect(newSessionDraftBlockedReason(typed("/goal clear"), GOALS)).toBe(
      "A new session has no goal to clear. Start it with /goal <objective>.",
    );
  });

  test("refuses /compact without an existing session", () => {
    const compactDraft: AgentChatComposerDraft = {
      segments: [
        { id: "c1", kind: "slash_command", command: MANUAL_SESSION_COMPACTION_SLASH_COMMAND },
      ],
      attachments: [],
    };
    expect(newSessionDraftBlockedReason(compactDraft, GOALS)).toContain("/compact");
  });

  test("counts an attachment that is not staged yet", () => {
    const draft = {
      ...pickedGoal("finish tests"),
      attachments: [createComposerAttachment({ name: "a.png", kind: "image" })],
    };
    expect(newSessionDraftBlockedReason(draft, GOALS)).toContain("attachment");
  });

  test("allows ordinary text without goals", () => {
    expect(newSessionDraftBlockedReason(typed("Hello world"), NO_GOALS)).toBeNull();
    expect(newSessionDraftBlockedReason(typed("/goals are listed here"), NO_GOALS)).toBeNull();
  });
});

describe("requireSystemCommandSessionTarget", () => {
  test("refuses a system command without a selected session", () => {
    expect(() =>
      requireSystemCommandSessionTarget(
        [{ kind: "slash_command", command: MANUAL_SESSION_COMPACTION_SLASH_COMMAND }],
        false,
      ),
    ).toThrow("/compact requires an existing selected session.");
    expect(() =>
      requireSystemCommandSessionTarget(
        [{ kind: "slash_command", command: MANUAL_SESSION_COMPACTION_SLASH_COMMAND }],
        true,
      ),
    ).not.toThrow();
  });
});
