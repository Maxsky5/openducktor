import { describe, expect, test } from "bun:test";
import {
  formatMessageContextText,
  formatSessionId,
  formatSessionLink,
  type SessionAddress,
} from "@openducktor/contracts";
import { createMemoryClientStorage } from "../platform/client-storage";
import {
  type AgentChatComposerDraft,
  applyComposerDraftEdit,
  createFileReferenceSegment,
  createSessionMentionSegment,
  createTextSegment,
} from "./agent-chat-composer-draft";
import {
  draftToSerializedText,
  draftToUserMessageParts,
  userMessagePartsToComposerDraft,
} from "./agent-chat-composer-message-parts";
import {
  readAgentChatDraftFromStorage,
  writeAgentChatDraftToStorage,
} from "./agent-chat-draft-storage";

const session: SessionAddress = {
  workspaceId: "ws-1",
  kind: "task",
  taskId: "odt-42",
  role: "build",
  externalSessionId: "ses-9",
};
const chat: SessionAddress = { workspaceId: "ws-1", kind: "workspace", workspaceSessionId: "c-1" };
const file = { id: "f1", path: "src/app.ts", name: "app.ts", kind: "code" as const };
const draftOf = (...segments: AgentChatComposerDraft["segments"]): AgentChatComposerDraft => ({
  segments,
  attachments: [],
});

describe("session mention drafts", () => {
  test("writes markers and one envelope around structured parts", () => {
    const draft = draftOf(
      createTextSegment("See "),
      createSessionMentionSegment(session, "Fix login · Builder"),
      createTextSegment(" and "),
      createFileReferenceSegment(file),
      createTextSegment(" now"),
    );
    const parts = draftToUserMessageParts(draft);
    expect(parts.map((part) => part.kind)).toEqual(["text", "file_reference", "text"]);
    const text = parts.map((part) => (part.kind === "text" ? part.text : "")).join("");
    expect(text).toBe(
      formatMessageContextText({
        sender: null,
        body: [
          { kind: "text", text: "See " },
          { kind: "context", context: { kind: "session", session, title: "Fix login · Builder" } },
          { kind: "text", text: " and  now" },
        ],
      }),
    );
  });

  test("rebuilds chips from sent parts", () => {
    const draft = draftOf(
      createTextSegment("See "),
      createSessionMentionSegment(session, "Fix login · Builder"),
      createTextSegment(" and "),
      createFileReferenceSegment(file),
      createTextSegment(" now"),
    );
    const rebuilt = userMessagePartsToComposerDraft(draftToUserMessageParts(draft));
    expect(
      rebuilt.segments.map((segment) =>
        segment.kind === "text"
          ? segment.text
          : segment.kind === "session_mention"
            ? segment.label
            : segment.kind,
      ),
    ).toEqual(["See ", "Fix login · Builder", " and ", "file_reference", " now"]);
  });

  test("keeps the sender of an edited agent message out of its text", () => {
    for (const sender of [
      { kind: "tools" as const },
      {
        kind: "session" as const,
        sessionId: formatSessionId(chat),
        link: formatSessionLink(chat),
        displayName: "Plan",
      },
    ]) {
      const text = formatMessageContextText({
        sender,
        body: [{ kind: "text", text: "Run the tests." }],
      });
      const rebuilt = userMessagePartsToComposerDraft([{ kind: "text", text }]);
      expect(rebuilt.sender).toEqual(sender);
      expect(draftToSerializedText(rebuilt)).toBe("Run the tests.");
      expect(draftToUserMessageParts(rebuilt)).toEqual([{ kind: "text", text }]);
    }
  });

  test("shows chip labels in the visible text", () => {
    const draft = draftOf(
      createTextSegment("Use "),
      createSessionMentionSegment(chat, "Plan"),
      createTextSegment("."),
    );
    expect(draftToSerializedText(draft)).toBe("Use Plan.");
  });

  test("replaces the @query with a chip, and the encoder spaces it from the words around it", () => {
    const text = createTextSegment("Ask @fix", "t1");
    const result = applyComposerDraftEdit(draftOf(text), {
      type: "insert_session_mention",
      textSegmentId: "t1",
      rangeStart: 4,
      rangeEnd: 8,
      session,
      label: "Fix login · Builder",
    });
    expect(
      result?.draft.segments.map((segment) =>
        segment.kind === "text" ? segment.text : segment.kind,
      ),
    ).toEqual(["Ask ", "session_mention", ""]);
    expect(result?.focusTarget?.offset).toBe(0);
    const typed = draftOf(
      createTextSegment("Ask"),
      createSessionMentionSegment(session, "Fix login · Builder"),
      createTextSegment("now"),
    );
    const sent = draftToUserMessageParts(typed)
      .map((part) => (part.kind === "text" ? part.text : ""))
      .join("");
    expect(sent).toStartWith("Ask [Session: Fix login · Builder; ref=s1] now");
  });

  test("round-trips a session chip through draft storage", () => {
    const storage = createMemoryClientStorage();
    const identity = { workspaceId: "ws-1", workspaceSessionId: "c-2" };
    const draft = draftOf(
      createTextSegment("See "),
      createSessionMentionSegment(chat, "Plan", "m1"),
    );
    writeAgentChatDraftToStorage({
      storage,
      identity,
      taskId: null,
      draft,
      updatedAt: new Date().toISOString(),
    });
    const restored = readAgentChatDraftFromStorage({ storage, identity, now: new Date() });
    expect(restored.status).toBe("restored");
    if (restored.status !== "restored") return;
    expect(restored.value.draft.segments).toContainEqual({
      id: "m1",
      kind: "session_mention",
      session: chat,
      label: "Plan",
    });
  });
});
