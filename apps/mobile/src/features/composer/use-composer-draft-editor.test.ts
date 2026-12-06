import "@openducktor/frontend-core/test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import {
  type AgentChatComposerDraft,
  type AgentChatComposerSegment,
  createEmptyComposerDraft,
  createSessionMentionSegment,
  createSlashCommandSegment,
  createTextSegment,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { act, renderHook } from "@testing-library/react";
import { layoutComposerDraft } from "./composer-text";
import { useComposerDraftEditor } from "./use-composer-draft-editor";

type SessionLinkConverter = (text: string) => Promise<AgentChatComposerSegment[] | null>;

const review = { id: "review", trigger: "review", title: "review", hints: [] };

const draftWith = (text: string, id: string): AgentChatComposerDraft => ({
  segments: [createTextSegment(text, id)],
  attachments: [],
});

const renderEditor = (
  initial: AgentChatComposerDraft,
  convertSessionLinks: SessionLinkConverter | null = null,
) => {
  const commits: AgentChatComposerDraft[] = [];
  const hook = renderHook(
    ({ draft }: { draft: AgentChatComposerDraft }) =>
      useComposerDraftEditor({
        draft,
        commitDraft: (next) => commits.push(next),
        sessionMentions: convertSessionLinks && {
          resolvePastedText: convertSessionLinks,
          chipDisplays: {},
          openSession: () => {},
          reportLinkCheckFailure: () => {},
        },
      }),
    { initialProps: { draft: initial } },
  );
  return { ...hook, commits };
};

const segmentTexts = (draft: AgentChatComposerDraft | undefined) =>
  draft?.segments.map((segment) => (segment.kind === "text" ? segment.text : segment.kind));

describe("useComposerDraftEditor", () => {
  test("keeps the caret in the field when a send clears the focused draft", () => {
    const { result, rerender } = renderEditor(draftWith("Fix the build", "text-1"));
    act(() => result.current.noteFocus(true));
    rerender({ draft: createEmptyComposerDraft() });

    expect(result.current.selectionRequest).toMatchObject({ position: 0 });
  });

  test("puts the caret at the end of a restored draft", () => {
    const { result, rerender } = renderEditor(createEmptyComposerDraft());
    act(() => result.current.noteFocus(true));
    rerender({ draft: draftWith("Fix the build", "text-2") });

    expect(result.current.selectionRequest).toMatchObject({ position: 13 });
    expect(result.current.caret).toEqual({ segmentId: "text-2", offset: 13 });
  });

  test("does not move the caret for a draft from outside an unfocused field", () => {
    const { result, rerender } = renderEditor(createEmptyComposerDraft());
    rerender({ draft: draftWith("Saved draft", "text-3") });

    expect(result.current.selectionRequest).toBeNull();
    expect(result.current.caret).toBeNull();
  });

  test("removes a chip with a backspace and moves the caret to where it was", () => {
    const draft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("go ", "text-4"),
        createSlashCommandSegment(review, "chip"),
        createTextSegment("", "text-5"),
      ],
      attachments: [],
    };
    const { result, commits } = renderEditor(draft);
    // A backspace after the chip deletes the last character of its text.
    act(() => result.current.changeText(layoutComposerDraft(draft).text.slice(0, -1)));

    expect(commits.at(-1)?.segments.map((segment) => segment.kind)).toEqual(["text"]);
    expect(result.current.selectionRequest).toMatchObject({ position: 3 });
  });

  test("moves a caret that a tap puts inside a chip to the end of the chip", async () => {
    const draft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("go ", "text-7"),
        createSlashCommandSegment(review, "chip-2"),
        createTextSegment(" now", "text-8"),
      ],
      attachments: [],
    };
    const chip = layoutComposerDraft(draft).spans[1];
    if (!chip) throw new Error("The draft has no chip.");
    const { result } = renderEditor(draft);
    await act(async () => {
      result.current.select(chip.start + 2, chip.start + 2);
      await new Promise<number>((resolve) => requestAnimationFrame(resolve));
    });
    expect(result.current.selectionRequest).toMatchObject({ position: chip.end });
    expect(result.current.caret).toEqual({ segmentId: "text-8", offset: 0 });
  });

  test("puts the caret after a chip that a suggestion inserted", () => {
    const { result, commits } = renderEditor(draftWith("/rev", "text-6"));
    act(() => {
      result.current.applyStructuralEdit({
        type: "insert_slash_command",
        textSegmentId: "text-6",
        rangeStart: 0,
        rangeEnd: 4,
        command: review,
      });
    });
    const inserted = commits.at(-1);
    if (!inserted) throw new Error("The edit committed no draft.");
    const chip = layoutComposerDraft(inserted).spans.find((span) => span.kind === "chip");

    expect(result.current.selectionRequest).toMatchObject({ position: chip?.end });
  });

  test("turns the pasted copy of a link into a chip, not an earlier copy", async () => {
    const link = "openducktor://session?workspace=ws-1&kind=workspace&session=chat-7";
    const chip = createSessionMentionSegment(
      { workspaceId: "ws-1", kind: "workspace", workspaceSessionId: "chat-7" },
      "Plan",
      "chip-1",
    );
    const { result, commits } = renderEditor(draftWith(`${link} and `, "text-9"), async () => [
      chip,
    ]);
    await act(async () => {
      result.current.changeText(`${link} and ${link}`);
      await Promise.resolve();
    });

    expect(segmentTexts(commits.at(-1))).toEqual([`${link} and `, "session_mention", ""]);
  });

  test("keeps pasted text when the draft changed before the check ended", async () => {
    const link = "openducktor://session?workspace=ws-1&kind=workspace&session=chat-7";
    let finish: (segments: AgentChatComposerSegment[]) => void = () => {};
    const { result, rerender, commits } = renderEditor(
      draftWith("", "text-10"),
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    act(() => result.current.changeText(link));
    // A send clears the draft while the check runs.
    rerender({ draft: createEmptyComposerDraft() });
    const count = commits.length;
    await act(async () => {
      finish([
        createSessionMentionSegment(
          { workspaceId: "ws-1", kind: "workspace", workspaceSessionId: "chat-7" },
          "Plan",
        ),
      ]);
      await Promise.resolve();
    });

    expect(commits.length).toBe(count);
  });

  test("converts the whole link when a paste replaces a similar link", async () => {
    const oldLink = "openducktor://session?workspace=ws-1&kind=workspace&session=old-chat";
    const newLink = "openducktor://session?workspace=ws-1&kind=workspace&session=new-chat";
    const chip = createSessionMentionSegment(
      { workspaceId: "ws-1", kind: "workspace", workspaceSessionId: "new-chat" },
      "New",
      "chip-2",
    );
    const asked: string[] = [];
    const { result, commits } = renderEditor(
      draftWith(`See ${oldLink} now`, "text-11"),
      async (text) => {
        asked.push(text);
        return text === newLink ? [chip] : null;
      },
    );
    await act(async () => {
      result.current.changeText(`See ${newLink} now`);
      await Promise.resolve();
    });

    expect(asked).toEqual([newLink]);
    expect(segmentTexts(commits.at(-1))).toEqual(["See ", "session_mention", " now"]);
  });
});
