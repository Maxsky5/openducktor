import "@openducktor/frontend-core/test-support/dom-environment";
import { describe, expect, mock, test } from "bun:test";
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
import {
  type ComposerEditorSessionMentions,
  useComposerDraftEditor,
} from "./use-composer-draft-editor";

type SessionLinkConverter = (text: string) => Promise<AgentChatComposerSegment[] | null>;

const review = { id: "review", trigger: "review", title: "review", hints: [] };
const emptyDisplays = {};

type EditorProps = {
  draft: AgentChatComposerDraft;
  chipDisplays?: ComposerEditorSessionMentions["chipDisplays"];
};

const draftWith = (text: string, id: string): AgentChatComposerDraft => ({
  segments: [createTextSegment(text, id)],
  attachments: [],
});

const renderEditor = (
  initial: AgentChatComposerDraft,
  convertSessionLinks: SessionLinkConverter | null = null,
) => {
  const commits: AgentChatComposerDraft[] = [];
  const showModel = mock();
  const initialProps: EditorProps = { draft: initial };
  const hook = renderHook(
    ({ draft, chipDisplays = emptyDisplays }: EditorProps) =>
      useComposerDraftEditor({
        fontScale: 1,
        draft,
        commitDraft: (next) => commits.push(next),
        sessionMentions: {
          resolvePastedText: convertSessionLinks,
          chipDisplays,
          showModel,
          openSession: () => {},
          reportLinkCheckFailure: () => {},
        },
      }),
    { initialProps },
  );
  return { ...hook, commits, showModel };
};

const lyra = {
  runtimeKind: "claude",
  runtimeProfileId: "claude",
  providerId: "claude",
  modelId: "lyra-3",
} as const;

type Editor = ReturnType<typeof renderEditor>["result"];

/** Focuses the field with the caret at `caret` and picks Lyra for the query `@lyra` before it. */
const pickLyra = (result: Editor, caret: number, textSegmentId: string) => {
  result.current.noteFocus(true);
  result.current.select(caret, caret);
  result.current.applyStructuralEdit({
    type: "insert_model_mention",
    textSegmentId,
    rangeStart: caret - 5,
    rangeEnd: caret,
    target: lyra,
  });
};

const nextFrame = () =>
  act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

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

  test("keeps a removed model out of the draft when the keyboard repeats Backspace", () => {
    const draft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("go ", "text-4"),
        {
          kind: "model_mention",
          id: "chip",
          target: {
            runtimeKind: "opencode",
            runtimeProfileId: "opencode",
            modelId: "gpt-6-luna",
            providerId: "openai",
          },
        },
        createTextSegment(" now", "text-5"),
      ],
      attachments: [],
    };
    const { result, commits, rerender } = renderEditor(draft);
    rerender({ draft, chipDisplays: { chip: { label: "GPT-6 Luna", unavailable: false } } });
    const text = result.current.layout.text;
    const tail = " now";
    const before = text.slice(0, -tail.length);
    for (const removed of [1, 2, 12]) {
      act(() => result.current.changeText(before.slice(0, -removed) + tail));
      const next = result.current.draftRef.current;
      expect(segmentTexts(next)).toEqual(["go  now"]);
      expect(result.current.selectionRequest).toMatchObject({ position: 3 });
      rerender({ draft: next });
    }
    act(() => result.current.changeText("go here now"));
    expect(segmentTexts(commits.at(-1))).toEqual(["go here now"]);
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

  test("shows the full model target on tap without changing the draft", async () => {
    const target = {
      runtimeKind: "opencode",
      runtimeProfileId: "opencode",
      modelId: "deepseek-v4.1-flash",
      providerId: "opencode-go",
    } as const;
    const draft: AgentChatComposerDraft = {
      segments: [
        { kind: "model_mention", id: "model", target },
        createTextSegment(" here", "after"),
      ],
      attachments: [],
    };
    const { result, commits, showModel } = renderEditor(draft);
    await act(async () => {
      result.current.select(5, 5);
      await new Promise<number>((resolve) => requestAnimationFrame(resolve));
    });
    expect(showModel).toHaveBeenCalledWith(target, false);
    expect(commits).toHaveLength(0);
    expect(result.current.caret).toEqual({ segmentId: "after", offset: 0 });
  });

  test("keeps the caret in the same text run when a model label changes length", async () => {
    const draft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("Check ", "before"),
        {
          kind: "model_mention",
          id: "model",
          target: {
            runtimeKind: "claude",
            runtimeProfileId: "review",
            modelId: "claude-haiku-5-5",
            providerId: "claude",
          },
        },
        createTextSegment(" @haiku:review", "after"),
      ],
      attachments: [],
    };
    const { result, rerender } = renderEditor(draft);
    const end = result.current.layout.text.length;
    act(() => {
      result.current.noteFocus(true);
      result.current.select(end, end);
    });
    const chipDisplays = { model: { label: "Haiku 5.5 · Review lab", unavailable: false } };
    rerender({ draft, chipDisplays });
    expect(result.current.layout.text.length).toBeGreaterThan(end);
    expect(result.current.caret).toEqual({ segmentId: "after", offset: " @haiku:review".length });
    expect(result.current.selectionRequest).toBeNull();

    act(() => result.current.select(2, 2));
    rerender({ draft });
    expect(result.current.selectionRequest).toBeNull();
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(result.current.selectionRequest).toEqual({ position: 2 });
  });

  test("places the caret after the displayed model name when a suggestion replaces its query", () => {
    const { result, rerender, showModel } = renderEditor(draftWith("Ask @vega now", "query"));
    act(() => {
      result.current.noteFocus(true);
      result.current.applyStructuralEdit({
        type: "insert_model_mention",
        textSegmentId: "query",
        rangeStart: 4,
        rangeEnd: 9,
        target: {
          runtimeKind: "opencode",
          runtimeProfileId: "opencode",
          providerId: "vega",
          modelId: "vega-2-pro",
        },
      });
    });
    const draft = result.current.draftRef.current;
    const model = draft.segments.find((segment) => segment.kind === "model_mention");
    if (!model) throw new Error("Missing model mention");
    rerender({
      draft,
      chipDisplays: { [model.id]: { label: "Vega V4.1 Pro Flash 1214", unavailable: false } },
    });
    const { text } = result.current.layout;
    const after = text.indexOf(" now");
    expect(result.current.selectionRequest).toEqual({ position: after });
    act(() => result.current.changeText(text.slice(0, after) + " to check" + text.slice(after)));
    expect(segmentTexts(result.current.draftRef.current)).toEqual([
      "Ask ",
      "model_mention",
      " to check now",
    ]);
    expect(showModel).not.toHaveBeenCalled();
  });

  test("keeps a picked model when keys edit the text from before the pick", async () => {
    const { result, rerender, showModel } = renderEditor(draftWith("Ask @lyra", "query"));
    act(() => pickLyra(result, 9, "query"));
    rerender({ draft: result.current.draftRef.current });
    // The native field drops the text of the pick, so each key edits the text from before it.
    for (const native of ["Ask @lyrat", "Ask @lyrate", "Ask @lyrates", "Ask @lyratest"]) {
      act(() => {
        result.current.changeText(native);
        result.current.select(native.length, native.length);
      });
      rerender({ draft: result.current.draftRef.current });
    }
    await nextFrame();

    const draft = result.current.draftRef.current;
    expect(segmentTexts(draft)).toEqual(["Ask ", "model_mention", "test"]);
    expect(draft.segments[1]).toMatchObject({ kind: "model_mention", target: lyra });
    expect(result.current.selectionRequest).toEqual({
      position: result.current.layout.text.length,
    });
    expect(showModel).not.toHaveBeenCalled();

    // The field shows the draft again, so the next key edits that text.
    const { text } = result.current.layout;
    act(() => {
      result.current.select(text.length, text.length);
      result.current.changeText(`${text}!`);
    });
    expect(segmentTexts(result.current.draftRef.current)).toEqual([
      "Ask ",
      "model_mention",
      "test!",
    ]);
  });

  test("keeps the caret after a key that comes before the pick renders", () => {
    const { result, rerender } = renderEditor(draftWith("Ask @lyra", "query"));
    act(() => {
      pickLyra(result, 9, "query");
      result.current.changeText("Ask @lyrat");
      result.current.select(10, 10);
    });
    rerender({ draft: result.current.draftRef.current });
    const { text } = result.current.layout;
    expect(result.current.selectionRequest).toEqual({ position: text.length });

    act(() => result.current.changeText(`${text}e`));
    expect(segmentTexts(result.current.draftRef.current)).toEqual(["Ask ", "model_mention", "te"]);
  });

  test("types the keys in order after a model picked before other text", () => {
    const { result, rerender } = renderEditor(draftWith("Ask @lyra now", "query"));
    act(() => pickLyra(result, 9, "query"));
    rerender({ draft: result.current.draftRef.current });
    for (const native of ["Ask @lyra  now", "Ask @lyra t now", "Ask @lyra to now"]) {
      const caret = native.length - " now".length;
      act(() => {
        result.current.changeText(native);
        result.current.select(caret, caret);
      });
      rerender({ draft: result.current.draftRef.current });
    }
    expect(segmentTexts(result.current.draftRef.current)).toEqual([
      "Ask ",
      "model_mention",
      " to now",
    ]);
  });

  test("types one key after a new line that the field shows", () => {
    const { result, rerender } = renderEditor(draftWith("@unknown", "query"));
    act(() => {
      result.current.noteFocus(true);
      result.current.select(8, 8);
      result.current.applyStructuralEdit({
        type: "insert_newline",
        segmentId: "query",
        caretOffset: 8,
      });
    });
    rerender({ draft: result.current.draftRef.current });
    // iOS reports no caret after the text of the edit.
    act(() => result.current.changeText("@unknown\na"));
    expect(segmentTexts(result.current.draftRef.current)).toEqual(["@unknown\na"]);
  });

  test("shows a picked model on a tap at the caret from before the pick", async () => {
    const { result, rerender, showModel } = renderEditor(draftWith("Ask @lyra", "query"));
    act(() => pickLyra(result, 9, "query"));
    rerender({ draft: result.current.draftRef.current });
    // iOS reports no caret after the text of the pick, so this caret comes from a tap.
    act(() => result.current.select(9, 9));
    await nextFrame();
    expect(showModel).toHaveBeenCalledWith(lyra, false);
  });

  test("puts the caret after a chip that a suggestion inserted", () => {
    const { result, commits, rerender } = renderEditor(draftWith("/rev", "text-6"));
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
    rerender({ draft: inserted });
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

describe("useComposerDraftEditor prediction", () => {
  const renderWithPrediction = (initial: AgentChatComposerDraft, text: string | null) => {
    const prediction = text === null ? null : { text };
    const commits: AgentChatComposerDraft[] = [];
    const hook = renderHook(
      ({ draft }: { draft: AgentChatComposerDraft }) =>
        useComposerDraftEditor({
          draft,
          fontScale: 1,
          commitDraft: (next) => commits.push(next),
          prediction,
        }),
      { initialProps: { draft: initial } },
    );
    return { ...hook, commits };
  };

  test("a space in the empty draft inserts the prediction with the caret at its end", () => {
    const { result, commits } = renderWithPrediction(createEmptyComposerDraft(), "Run the tests");
    act(() => result.current.changeText(" "));

    expect(segmentTexts(commits.at(-1))).toEqual(["Run the tests"]);
    expect(result.current.selectionRequest).toEqual({ position: "Run the tests".length });
  });

  test("a space types a space when the composer offers no prediction", () => {
    const { result, commits } = renderWithPrediction(createEmptyComposerDraft(), null);
    act(() => result.current.changeText(" "));

    expect(segmentTexts(commits.at(-1))).toEqual([" "]);
  });

  test("the hint accept focuses the field and leaves a typed draft as it is", () => {
    const empty = renderWithPrediction(createEmptyComposerDraft(), "Run the tests");
    act(() => {
      empty.result.current.acceptPrediction({ focus: true });
    });
    expect(empty.result.current.selectionRequest).toEqual({
      position: "Run the tests".length,
      focus: true,
    });

    const typed = renderWithPrediction(draftWith("Fix", "text-1"), "Run the tests");
    let accepted = true;
    act(() => {
      accepted = typed.result.current.acceptPrediction();
    });
    expect(accepted).toBe(false);
    expect(typed.commits).toEqual([]);
  });
});
