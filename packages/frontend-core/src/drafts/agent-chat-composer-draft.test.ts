import { describe, expect, test } from "bun:test";
import { appendWorkflowEditorContext } from "@openducktor/contracts";
import {
  type AgentChatComposerDraft,
  acceptedPredictionDraft,
  appendTextToDraft,
  applyComposerDraftEdit,
  createComposerAttachment,
  createFileReferenceSegment,
  createPullRequestReferenceSegment,
  createSlashCommandSegment,
  createSubagentReferenceSegment,
  createEmptyComposerDraft,
  createTextSegment,
  normalizeComposerDraft,
  readFileTriggerMatchForDraft,
  readPullRequestTriggerMatchForDraft,
  readSkillTriggerMatchForDraft,
  readSlashTriggerMatchForDraft,
} from "./agent-chat-composer-draft";
import {
  draftToSerializedText,
  draftToUserMessageParts,
  userMessagePartsToComposerDraft,
} from "./agent-chat-composer-message-parts";

const WORKFLOW_CONTEXT = {
  workflowId: "bug-fix",
  name: "Bug fix",
  source: "custom" as const,
  hasDraft: true,
  version: null,
};

const COMMAND = {
  id: "compact",
  trigger: "compact",
  title: "compact",
  hints: ["compact"],
};

const FILE = {
  id: "src/main.ts",
  path: "src/main.ts",
  name: "main.ts",
  kind: "code" as const,
};

const SKILL = {
  id: "/skills/review/SKILL.md",
  name: "review",
  path: "/skills/review/SKILL.md",
  title: "Review",
};

const SUBAGENT = {
  id: "reviewer",
  name: "reviewer",
  label: "Reviewer",
  description: "Reviews the requested change.",
};

describe("applyComposerDraftEdit", () => {
  test("inserts subagent references from an @query range and serializes them", () => {
    const draft: AgentChatComposerDraft = {
      segments: [createTextSegment("ask @rev now", "text-1")],
      attachments: [],
    };

    const result = applyComposerDraftEdit(draft, {
      type: "insert_subagent_reference",
      textSegmentId: "text-1",
      rangeStart: 4,
      rangeEnd: 8,
      subagent: SUBAGENT,
    });

    expect(result?.draft.segments).toEqual([
      expect.objectContaining({ id: "text-1", kind: "text", text: "ask " }),
      expect.objectContaining({ kind: "subagent_reference", subagent: SUBAGENT }),
      expect.objectContaining({ kind: "text", text: " now" }),
    ]);
    expect(result?.focusTarget).toEqual({
      segmentId: expect.any(String),
      offset: 0,
    });
    expect(draftToSerializedText(result?.draft ?? draft)).toBe("ask @reviewer now");
  });

  test("inserts skill references in the middle of text and serializes them", () => {
    const draft: AgentChatComposerDraft = {
      segments: [createTextSegment("use $rev now", "text-1")],
      attachments: [],
    };

    const result = applyComposerDraftEdit(draft, {
      type: "insert_skill_reference",
      textSegmentId: "text-1",
      rangeStart: 4,
      rangeEnd: 8,
      skill: SKILL,
    });

    expect(result?.draft.segments).toEqual([
      expect.objectContaining({ id: "text-1", kind: "text", text: "use " }),
      expect.objectContaining({ kind: "skill_mention", skill: SKILL }),
      expect.objectContaining({ kind: "text", text: " now" }),
    ]);
    expect(result?.focusTarget).toEqual({
      segmentId: expect.any(String),
      offset: 0,
    });
    expect(draftToSerializedText(result?.draft ?? draft)).toBe("use $review now");
  });

  test("inserts a newline into a text segment and returns a focus target", () => {
    const draft: AgentChatComposerDraft = {
      segments: [createTextSegment("hello world", "text-1")],
      attachments: [],
    };

    const result = applyComposerDraftEdit(draft, {
      type: "insert_newline",
      segmentId: "text-1",
      caretOffset: 5,
    });

    expect(result).toEqual({
      draft: {
        segments: [expect.objectContaining({ id: "text-1", kind: "text", text: "hello\n world" })],
        attachments: [],
      },
      focusTarget: {
        segmentId: "text-1",
        offset: 6,
      },
    });
  });

  test("removes a slash command and merges adjacent text segments", () => {
    const draft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("before ", "text-before"),
        createSlashCommandSegment(COMMAND, "slash-1"),
        createTextSegment(" after", "text-after"),
      ],
      attachments: [],
    };

    const result = applyComposerDraftEdit(draft, {
      type: "remove_slash_command",
      segmentId: "slash-1",
    });

    expect(result).toEqual({
      draft: {
        segments: [
          expect.objectContaining({ id: "text-before", kind: "text", text: "before  after" }),
        ],
        attachments: [],
      },
      focusTarget: {
        segmentId: "text-before",
        offset: 7,
      },
    });
  });

  test("only exposes slash autocomplete at the beginning of the draft", () => {
    const draft: AgentChatComposerDraft = {
      segments: [createTextSegment("hello /compact", "text-1")],
      attachments: [],
    };

    expect(readSlashTriggerMatchForDraft(draft, "text-1", 14)).toBeNull();
  });

  test("does not expose slash autocomplete when a slash command chip already exists", () => {
    const draft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("", "text-1"),
        createSlashCommandSegment(COMMAND, "slash-1"),
        createTextSegment("/compact", "text-2"),
      ],
      attachments: [],
    };

    expect(readSlashTriggerMatchForDraft(draft, "text-2", 8)).toBeNull();
  });

  test("does not expose slash autocomplete after a file reference chip", () => {
    const draft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("", "text-1"),
        createFileReferenceSegment(FILE, "file-1"),
        createTextSegment(" /compact", "text-2"),
      ],
      attachments: [],
    };

    expect(readSlashTriggerMatchForDraft(draft, "text-2", 9)).toBeNull();
  });

  test("does not insert a slash command after a file reference chip", () => {
    const draft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("", "text-1"),
        createFileReferenceSegment(FILE, "file-1"),
        createTextSegment("/compact", "text-2"),
      ],
      attachments: [],
    };

    const result = applyComposerDraftEdit(draft, {
      type: "insert_slash_command",
      textSegmentId: "text-2",
      rangeStart: 0,
      rangeEnd: 8,
      command: COMMAND,
    });

    expect(result).toBeNull();
  });

  test("exposes skill autocomplete from a dollar trigger in text", () => {
    const draft: AgentChatComposerDraft = {
      segments: [createTextSegment("please $rev now", "text-1")],
      attachments: [],
    };

    expect(readSkillTriggerMatchForDraft(draft, "text-1", 11)).toEqual({
      query: "rev",
      rangeStart: 7,
      rangeEnd: 11,
    });
    expect(readSkillTriggerMatchForDraft(draft, "text-1", 15)).toBeNull();
  });

  test("replaces an @query range with a file reference chip", () => {
    const draft: AgentChatComposerDraft = {
      segments: [createTextSegment("see @src/ma now", "text-1")],
      attachments: [],
    };

    const result = applyComposerDraftEdit(draft, {
      type: "insert_file_reference",
      textSegmentId: "text-1",
      rangeStart: 4,
      rangeEnd: 11,
      file: FILE,
    });

    expect(result).toEqual({
      draft: {
        segments: [
          expect.objectContaining({ id: "text-1", kind: "text", text: "see " }),
          expect.objectContaining({ kind: "file_reference", file: FILE }),
          expect.objectContaining({ kind: "text", text: " now" }),
        ],
        attachments: [],
      },
      focusTarget: {
        segmentId: expect.any(String),
        offset: 0,
      },
    });
  });

  test("rejects invalid text replacement ranges", () => {
    const draft: AgentChatComposerDraft = {
      segments: [createTextSegment("use $review", "text-1")],
      attachments: [],
    };

    expect(
      applyComposerDraftEdit(draft, {
        type: "insert_skill_reference",
        textSegmentId: "text-1",
        rangeStart: 11,
        rangeEnd: 4,
        skill: SKILL,
      }),
    ).toBeNull();
    expect(
      applyComposerDraftEdit(draft, {
        type: "insert_skill_reference",
        textSegmentId: "text-1",
        rangeStart: 4,
        rangeEnd: 50,
        skill: SKILL,
      }),
    ).toBeNull();
  });

  test("removes a file reference and merges adjacent text segments", () => {
    const draft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("before ", "text-before"),
        createFileReferenceSegment(FILE, "file-1"),
        createTextSegment(" after", "text-after"),
      ],
      attachments: [],
    };

    const result = applyComposerDraftEdit(draft, {
      type: "remove_file_reference",
      segmentId: "file-1",
    });

    expect(result).toEqual({
      draft: {
        segments: [
          expect.objectContaining({ id: "text-before", kind: "text", text: "before  after" }),
        ],
        attachments: [],
      },
      focusTarget: {
        segmentId: "text-before",
        offset: 7,
      },
    });
  });

  test("removes a selected range spanning a file reference", () => {
    const draft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("hello\n", "text-before"),
        createFileReferenceSegment(FILE, "file-1"),
        createTextSegment("world", "text-after"),
      ],
      attachments: [],
    };

    const result = applyComposerDraftEdit(draft, {
      type: "remove_segment_range",
      startTextSegmentId: "text-before",
      startOffset: 6,
      endTextSegmentId: "text-after",
      endOffset: 5,
    });

    expect(result).toEqual({
      draft: {
        segments: [expect.objectContaining({ id: "text-before", kind: "text", text: "hello\n" })],
        attachments: [],
      },
      focusTarget: {
        segmentId: "text-before",
        offset: 6,
      },
    });
  });

  test("removes a subagent reference and merges adjacent text segments", () => {
    const draft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("before ", "text-before"),
        createSubagentReferenceSegment(SUBAGENT, "subagent-1"),
        createTextSegment(" after", "text-after"),
      ],
      attachments: [],
    };

    const result = applyComposerDraftEdit(draft, {
      type: "remove_subagent_reference",
      segmentId: "subagent-1",
    });

    expect(result).toEqual({
      draft: {
        segments: [
          expect.objectContaining({ id: "text-before", kind: "text", text: "before  after" }),
        ],
        attachments: [],
      },
      focusTarget: {
        segmentId: "text-before",
        offset: 7,
      },
    });
  });

  test("preserves the existing trailing text segment id when normalizing text after a file chip", () => {
    const draft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("before ", "text-before"),
        createFileReferenceSegment(FILE, "file-1"),
        createTextSegment(" after", "text-after"),
      ],
      attachments: [],
    };

    expect(normalizeComposerDraft(draft)).toEqual({
      segments: [
        expect.objectContaining({ id: "text-before", kind: "text", text: "before " }),
        expect.objectContaining({ id: "file-1", kind: "file_reference", file: FILE }),
        expect.objectContaining({ id: "text-after", kind: "text", text: " after" }),
      ],
      attachments: [],
    });
  });

  test("preserves attachments when normalizing an empty segment list", () => {
    const attachment = createComposerAttachment(
      {
        name: "brief.pdf",
        kind: "pdf",
        mime: "application/pdf",
        path: "/tmp/brief.pdf",
      },
      "attachment-1",
    );

    expect(
      normalizeComposerDraft<AgentChatComposerDraft>({
        segments: [],
        attachments: [attachment],
      }),
    ).toEqual({
      segments: [expect.objectContaining({ kind: "text", text: "" })],
      attachments: [attachment],
    });
  });

  test("serializes resumed typing after file chips with synthetic word spacing", () => {
    const draft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("And now tell me if ", "text-before"),
        createFileReferenceSegment(
          {
            ...FILE,
            id: "members-file",
            path: "apps/api/src/routes/members.ts",
            name: "members.ts",
          },
          "file-members",
        ),
        createTextSegment("and ", "text-middle"),
        createFileReferenceSegment(
          {
            ...FILE,
            id: "account-file",
            path: "apps/web/src/routes/_authenticated/account.tsx",
            name: "account.tsx",
          },
          "file-account",
        ),
        createTextSegment("are consistent?", "text-after"),
      ],
      attachments: [],
    };

    expect(draftToSerializedText(draft)).toBe(
      "And now tell me if @apps/api/src/routes/members.ts and @apps/web/src/routes/_authenticated/account.tsx are consistent?",
    );
  });

  test("exposes file autocomplete in the middle of draft text", () => {
    const draft: AgentChatComposerDraft = {
      segments: [createTextSegment("hello @src/ma world", "text-1")],
      attachments: [],
    };

    expect(readFileTriggerMatchForDraft(draft, "text-1", 13)).toEqual({
      query: "src/ma",
      rangeStart: 6,
      rangeEnd: 13,
    });
  });

  test("does not expose file autocomplete inside email-like text", () => {
    const draft: AgentChatComposerDraft = {
      segments: [createTextSegment("hello user@example.com", "text-1")],
      attachments: [],
    };

    expect(readFileTriggerMatchForDraft(draft, "text-1", 18)).toBeNull();
  });

  test("replaces a whitespace-only draft body when appending text", () => {
    const draft: AgentChatComposerDraft = {
      segments: [createTextSegment("    ", "text-1")],
      attachments: [],
    };

    expect(draftToSerializedText(appendTextToDraft(draft, "## Git Diff Comments"))).toBe(
      "## Git Diff Comments",
    );
  });
});

describe("pull request references", () => {
  const PULL_REQUEST = {
    number: 42,
    title: "Fix [auth] login",
    url: "https://github.com/acme/app/pull/42",
  };
  const LINK = "[PR #42: Fix \\[auth\\] login](https://github.com/acme/app/pull/42)";

  test.each([
    ["#", 1, ""],
    ["See #4", 6, "4"],
    ["(#login", 7, "login"],
    ['"#12', 4, "12"],
    ["a\n#x", 4, "x"],
  ])("opens the # trigger in %p", (text, caret, query) => {
    const segment = createTextSegment(text, "text-1");
    expect(
      readPullRequestTriggerMatchForDraft({ segments: [segment] }, segment.id, caret)?.query,
    ).toBe(query);
  });

  test.each([
    ["C#", 2],
    ["abc#1", 5],
    ["https://x.dev/page#top", 22],
    ["# Heading", 9],
    ["issue #12 is", 12],
    ["#12.", 4],
    ["#12)", 4],
    ["##", 2],
  ])("does not open the # trigger in %p", (text, caret) => {
    const segment = createTextSegment(text, "text-1");
    expect(readPullRequestTriggerMatchForDraft({ segments: [segment] }, segment.id, caret)).toBe(
      null,
    );
  });

  test("replaces the trigger with a chip that the agent gets as text in one part", () => {
    const draft = { segments: [createTextSegment("Review #fix now", "text-1")] };
    const result = applyComposerDraftEdit(draft, {
      type: "insert_pull_request_reference",
      textSegmentId: "text-1",
      rangeStart: 7,
      rangeEnd: 11,
      pullRequest: PULL_REQUEST,
    });
    expect(result?.draft.segments.map((segment) => segment.kind)).toEqual([
      "text",
      "pull_request_reference",
      "text",
    ]);
    expect(draftToUserMessageParts(result?.draft ?? draft)).toEqual([
      { kind: "text", text: `Review ${LINK} now` },
    ]);
  });

  test("keeps file references as their own parts around the pull request text", () => {
    const draft = normalizeComposerDraft({
      segments: [
        createPullRequestReferenceSegment(PULL_REQUEST),
        createTextSegment(" and "),
        createFileReferenceSegment(FILE),
      ],
    });
    expect(draftToUserMessageParts(draft)).toEqual([
      { kind: "text", text: `${LINK} and ` },
      { kind: "file_reference", file: FILE },
    ]);
  });

  test("puts a space between the chip and a word or chip next to it", () => {
    const draft = normalizeComposerDraft({
      segments: [
        createPullRequestReferenceSegment(PULL_REQUEST),
        createTextSegment("and"),
        createPullRequestReferenceSegment(PULL_REQUEST),
        createPullRequestReferenceSegment(PULL_REQUEST),
        createTextSegment(", done"),
      ],
    });
    expect(draftToUserMessageParts(draft)).toEqual([
      { kind: "text", text: `${LINK} and ${LINK} ${LINK}, done` },
    ]);
  });

  test("removes the whole chip", () => {
    const chip = createPullRequestReferenceSegment(PULL_REQUEST, "chip");
    const draft = normalizeComposerDraft({
      segments: [createTextSegment("a ", "before"), chip, createTextSegment(" b", "after")],
    });
    const result = applyComposerDraftEdit(draft, {
      type: "remove_pull_request_reference",
      segmentId: "chip",
    });
    expect(draftToSerializedText(result?.draft ?? draft)).toBe("a  b");
  });

  test("turns reference text of sent parts back into chips", () => {
    const draft = userMessagePartsToComposerDraft([{ kind: "text", text: `Review ${LINK} now` }]);
    expect(draft.segments).toEqual([
      expect.objectContaining({ kind: "text", text: "Review " }),
      expect.objectContaining({ kind: "pull_request_reference", pullRequest: PULL_REQUEST }),
      expect.objectContaining({ kind: "text", text: " now" }),
    ]);
  });
});

describe("userMessagePartsToComposerDraft", () => {
  test("leaves out the open workflow of a workflow editor chat message", () => {
    const draft = userMessagePartsToComposerDraft([
      { kind: "text", text: appendWorkflowEditorContext("Add a QA state", WORKFLOW_CONTEXT) },
    ]);

    expect(draftToSerializedText(draft)).toBe("Add a QA state");
  });
});

describe("acceptedPredictionDraft", () => {
  test("fills only a draft with no text, whitespace, chip, or file", () => {
    expect(acceptedPredictionDraft(createEmptyComposerDraft(), "Run the tests")?.segments).toEqual([
      expect.objectContaining({ kind: "text", text: "Run the tests" }),
    ]);
    const filled: AgentChatComposerDraft[] = [
      { segments: [createTextSegment("Fix")], attachments: [] },
      { segments: [createTextSegment(" ")], attachments: [] },
      {
        segments: [createTextSegment("")],
        attachments: [createComposerAttachment({ name: "a.png", kind: "image", path: "/a.png" })],
      },
    ];
    for (const draft of filled) expect(acceptedPredictionDraft(draft, "Run the tests")).toBeNull();
  });
});
