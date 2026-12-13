import { describe, expect, test } from "bun:test";
import {
  formatMessageContextText,
  formatSessionId,
  formatSessionLink,
  type SessionAddress,
} from "@openducktor/contracts";
import {
  sessionDirectoryConnectionFixture,
  sessionEntryFixture,
} from "../test-support/session-directory-fixtures";
import {
  type AgentChatComposerDraft,
  type AgentChatComposerFocusTarget,
  type AgentChatComposerSegment,
  createSessionMentionSegment,
  createTextSegment,
} from "./agent-chat-composer-draft";
import {
  draftToUserMessageParts,
  userMessagePartsToComposerDraft,
} from "./agent-chat-composer-message-parts";
import {
  convertPastedSessionLinks,
  resolveDraftSessionReferences,
  resolvePastedSessionLinks,
} from "./session-link-paste";

const chat: SessionAddress = { workspaceId: "ws-1", kind: "workspace", workspaceSessionId: "c-1" };
const task: SessionAddress = {
  workspaceId: "ws-1",
  kind: "task",
  taskId: "odt-42",
  role: "build",
  externalSessionId: "ses-9",
};
const link = formatSessionLink(chat);
const scope = { workspaceId: "ws-1", currentSessionId: null, context: null };

const draftOf = (...segments: AgentChatComposerDraft["segments"]): AgentChatComposerDraft => ({
  segments,
  attachments: [],
});

const segmentTexts = (draft: AgentChatComposerDraft | undefined) =>
  draft?.segments.map((segment) => {
    if (segment.kind === "text") return segment.text;
    if (segment.kind === "session_mention") return segment.label;
    throw new Error(`Unexpected ${segment.kind} segment`);
  });

const chipOf = async (): Promise<AgentChatComposerSegment[]> => [
  createSessionMentionSegment(chat, "Plan"),
];

/** Converts a paste of `text` that ends at `caret`, with the draft that the user has then. */
const convert = (
  draftAtPaste: AgentChatComposerDraft,
  caretAtPaste: AgentChatComposerFocusTarget,
  text: string,
  current: { draft: AgentChatComposerDraft; caret: AgentChatComposerFocusTarget | null } = {
    draft: draftAtPaste,
    caret: caretAtPaste,
  },
  resolve: (text: string) => Promise<AgentChatComposerSegment[] | null> = chipOf,
) =>
  convertPastedSessionLinks({
    text,
    draftAtPaste,
    caretAtPaste,
    resolve,
    readCurrent: () => current,
  });

describe("resolvePastedSessionLinks", () => {
  test("makes a chip for each session of the workspace and keeps other links as text", async () => {
    const { queryClient } = sessionDirectoryConnectionFixture([sessionEntryFixture(chat, "Plan")]);
    const other: SessionAddress = { ...chat, workspaceId: "ws-2" };
    const missing: SessionAddress = { ...chat, workspaceSessionId: "gone" };
    const text = `A ${link} B ${formatSessionLink(other)} C ${formatSessionLink(missing)}`;
    const segments = await resolvePastedSessionLinks({ queryClient, ...scope, text });
    expect(segmentTexts(segments ? draftOf(...segments) : undefined)).toEqual([
      "A ",
      "Plan",
      ` B ${formatSessionLink(other)} C ${formatSessionLink(missing)}`,
    ]);
  });

  test("keeps a link to the current session as text without a directory read", async () => {
    const { queryClient, requests } = sessionDirectoryConnectionFixture([
      sessionEntryFixture(chat, "Plan"),
    ]);
    const result = await resolvePastedSessionLinks({
      queryClient,
      workspaceId: "ws-1",
      currentSessionId: formatSessionId(chat),
      text: link,
    });
    expect(result).toBeNull();
    expect(requests).toEqual([]);
  });
});

describe("convertPastedSessionLinks", () => {
  test("replaces only the pasted copy of a link and moves the caret after the chip", async () => {
    // The same link is already in the draft as text before the paste.
    const draft = draftOf(createTextSegment(`${link} then see ${link} ok`, "t1"));
    const pasteEnd = `${link} then see ${link}`.length;
    const result = await convert(draft, { segmentId: "t1", offset: pasteEnd }, link);
    expect(segmentTexts(result?.draft)).toEqual([`${link} then see `, "Plan", " ok"]);
    expect(result?.focusTarget?.offset).toBe(0);
  });

  test("converts the whole link when a paste replaced part of it", async () => {
    const draft = draftOf(createTextSegment(`See ${link} now`, "t1"));
    const asked: string[] = [];
    const result = await convert(
      draft,
      { segmentId: "t1", offset: `See ${link}`.length },
      "c-1",
      undefined,
      async (text) => {
        asked.push(text);
        return chipOf();
      },
    );
    expect(asked).toEqual([link]);
    expect(segmentTexts(result?.draft)).toEqual(["See ", "Plan", " now"]);
  });

  test("keeps the text when the draft no longer holds the paste in its place", async () => {
    const draft = draftOf(createTextSegment(link, "t1"));
    const caret = { segmentId: "t1", offset: link.length };
    // A send cleared the draft, or the user edited the pasted text.
    await expect(
      convert(draft, caret, link, { draft: draftOf(createTextSegment("", "t2")), caret: null }),
    ).resolves.toBeNull();
    await expect(
      convert(draft, caret, link, { draft: draftOf(createTextSegment(`x${link}`, "t1")), caret }),
    ).resolves.toBeNull();
  });

  test("keeps the caret of a user who typed after the paste during the check", async () => {
    const draft = draftOf(createTextSegment(link, "t1"));
    const typed = `${link} please review`;
    const result = await convert(draft, { segmentId: "t1", offset: link.length }, link, {
      draft: draftOf(createTextSegment(typed, "t1")),
      caret: { segmentId: "t1", offset: typed.length },
    });
    const focus = result?.focusTarget;
    const focusText = result?.draft.segments.find((segment) => segment.id === focus?.segmentId);
    expect(focusText?.kind === "text" && focusText.text.slice(0, focus?.offset)).toBe(
      " please review",
    );
  });

  test("checks nothing for a paste without a session link", async () => {
    let asked = 0;
    const draft = draftOf(createTextSegment("plain text", "t1"));
    await expect(
      convert(draft, { segmentId: "t1", offset: 10 }, "plain text", undefined, async () => {
        asked += 1;
        return null;
      }),
    ).resolves.toBeNull();
    expect(asked).toBe(0);
  });
});

describe("resolveDraftSessionReferences", () => {
  test("turns links into chips and gives chips their current title", async () => {
    const { queryClient } = sessionDirectoryConnectionFixture([
      sessionEntryFixture(chat, "Plan"),
      sessionEntryFixture(task, "Fix login · Builder"),
    ]);
    const draft = await resolveDraftSessionReferences({
      queryClient,
      scope,
      draft: draftOf(
        createTextSegment(`See ${link} and `, "t1"),
        createSessionMentionSegment(task, "Old title"),
      ),
    });
    expect(segmentTexts(draft)).toEqual(["See ", "Plan", " and ", "Fix login · Builder", ""]);
  });

  test("keeps the title of a chip whose session is not available", async () => {
    const { queryClient } = sessionDirectoryConnectionFixture([]);
    const draft = await resolveDraftSessionReferences({
      queryClient,
      scope,
      draft: draftOf(createSessionMentionSegment(task, "Old title")),
    });
    expect(segmentTexts(draft)).toContain("Old title");
  });

  test("keeps the sender of an edited agent message", async () => {
    const { queryClient } = sessionDirectoryConnectionFixture([sessionEntryFixture(chat, "Plan")]);
    const text = formatMessageContextText({
      sender: { kind: "session", sessionId: formatSessionId(chat), link, displayName: "Plan" },
      body: [{ kind: "text", text: "Check it." }],
    });
    const draft = await resolveDraftSessionReferences({
      queryClient,
      scope,
      draft: userMessagePartsToComposerDraft([{ kind: "text", text }]),
    });
    expect(draftToUserMessageParts(draft)).toEqual([{ kind: "text", text }]);
  });

  test("rejects a send when the directory read fails", async () => {
    const { queryClient } = sessionDirectoryConnectionFixture([], "The host stopped.");
    await expect(
      resolveDraftSessionReferences({
        queryClient,
        scope,
        draft: draftOf(createTextSegment(`See ${link}`, "t1")),
      }),
    ).rejects.toThrow("The host stopped.");
  });

  test("reads nothing for a draft without session links or chips", async () => {
    const { queryClient, requests } = sessionDirectoryConnectionFixture([]);
    await resolveDraftSessionReferences({
      queryClient,
      scope,
      draft: draftOf(createTextSegment("No links here.", "t1")),
    });
    expect(requests).toEqual([]);
  });
});
