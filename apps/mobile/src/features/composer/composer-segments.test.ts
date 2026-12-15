import { describe, expect, test } from "bun:test";
import {
  formatModelMention,
  formatSessionLink,
  type SessionDirectoryEntry,
} from "@openducktor/contracts";
import {
  type AgentChatComposerDraft,
  appendTerminalExcerptToDraft,
  applyComposerDraftEdit,
  createFileReferenceSegment,
  createSkillReferenceSegment,
  createSlashCommandSegment,
  createSubagentReferenceSegment,
  createTextSegment,
  createSessionMentionSegment,
} from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { referenceChipColors } from "@/features/session/reference-chip-paint";
import { withAlpha } from "@/theme/color-alpha";
import { desktopChipRecipes, desktopColors, paletteColors } from "@/theme/desktop-colors";
import {
  buildComposerTokens,
  insertSuggestionEdit,
  readComposerTrigger,
  toReferenceSuggestion,
} from "./composer-segments";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";

const allSupport = {
  supportsSlashCommands: true,
  supportsFileSearch: true,
  supportsSubagentReferences: true,
  supportsSkillReferences: true,
  supportsPullRequestReferences: true,
  supportsSessionOrModelMentions: true,
};

const file = { id: "src/app.ts", path: "src/app.ts", name: "app.ts", kind: "code" as const };

describe("buildComposerTokens", () => {
  test("inserts a model at the query and preserves surrounding text", () => {
    const draft = {
      segments: [createTextSegment("Ask @opus:opencode now", "one")],
      attachments: [],
    };
    const trigger = readComposerTrigger(draft, "one", "Ask @opus:opencode".length, allSupport);
    if (!trigger) throw new Error("Missing reference trigger");
    expect(trigger.query).toBe("opus:opencode");
    const target = {
      runtimeKind: "opencode",
      runtimeProfileId: "team",
      providerId: "anthropic",
      modelId: "opus",
    } as const;
    const item = toReferenceSuggestion({
      kind: "model",
      id: formatModelMention(target),
      label: "Opus",
      harness: "OpenCode",
      profileName: "Team",
      providerName: "Anthropic",
      target,
    });
    const result = applyComposerDraftEdit(draft, insertSuggestionEdit(trigger, item));
    if (!result) throw new Error("Missing model edit");
    expect(buildComposerTokens(result.draft)).toMatchObject([
      { text: "Ask " },
      { chip: "model", runtime: { kind: "opencode" }, text: formatModelMention(target) },
      { text: " now" },
    ]);
    const mention = result.draft.segments[1];
    if (!mention) throw new Error("Missing model mention");
    expect(
      buildComposerTokens(result.draft, {
        [mention.id]: { unavailable: true, label: "Opus" },
      })[1],
    ).toMatchObject({ chip: "model", unavailable: true, text: formatModelMention(target) });
  });
  test("draws a session chip with its display and keeps the title of the draft", () => {
    const session = { workspaceId: "ws-1", kind: "workspace" as const, workspaceSessionId: "c-1" };
    const draft = {
      segments: [createSessionMentionSegment(session, "Old plan", "chip-1")],
      attachments: [],
    };
    expect(buildComposerTokens(draft)[0]).toMatchObject({ label: "Old plan", unavailable: false });
    expect(
      buildComposerTokens(draft, {
        "chip-1": { label: "Session not available", unavailable: true },
      })[0],
    ).toMatchObject({ label: "Session not available", unavailable: true });
    expect(draft.segments[0]).toMatchObject({ label: "Old plan" });
  });

  test("keeps segment order and labels each chip as the desktop chip", () => {
    const draft: AgentChatComposerDraft = {
      segments: [
        createTextSegment("", "t0"),
        createSlashCommandSegment(
          { id: "review", trigger: "review", title: "Review", source: "command", hints: [] },
          "c1",
        ),
        createTextSegment(" check ", "t1"),
        createFileReferenceSegment(file, "f1"),
        createTextSegment(" with ", "t2"),
        createSubagentReferenceSegment({ id: "w", name: "worker", label: "Worker" }, "s1"),
        createTextSegment(" ", "t3"),
        createSkillReferenceSegment({ id: "k", name: "lint", path: "/skills/lint" }, "k1"),
        createTextSegment("", "t4"),
      ],
      attachments: [],
    };

    const tokens = buildComposerTokens(draft);

    expect(
      tokens.map((token) => (token.kind === "text" ? `text:${token.text}` : token.label)),
    ).toEqual([
      "text:",
      "/review",
      "text: check ",
      "app.ts",
      "text: with ",
      "worker",
      "text: ",
      "lint",
      "text:",
    ]);
    expect(tokens[3]).toMatchObject({
      kind: "chip",
      chip: "file",
      fileKind: "code",
    });
  });

  test("includes terminal excerpts as inline chip tokens in segment order", () => {
    const draft = appendTerminalExcerptToDraft(
      { segments: [createTextSegment("Explain ", "t0")], attachments: [] },
      {
        terminalName: "Build",
        firstRow: 12,
        lastRow: 14,
        text: "error: boom\n  at line 2",
      },
      "ex1",
    );

    expect(buildComposerTokens(draft)).toEqual([
      { kind: "text", segmentId: "t0", text: "Explain " },
      {
        kind: "chip",
        segmentId: "ex1",
        chip: "terminal_excerpt",
        label: "Build lines 12-14",
        text: "Build (lines 12-14)",
        fileKind: "default",
        unavailable: false,
      },
      expect.objectContaining({ kind: "text", text: "" }),
    ]);
    expect(
      referenceChipColors(
        {
          palette: paletteColors,
          desktop: desktopColors.dark,
          chip: desktopChipRecipes.dark,
        },
        "terminal_excerpt",
      ),
    ).toEqual({
      backgroundColor: withAlpha(paletteColors.emerald500, desktopChipRecipes.dark.fill),
      borderColor: withAlpha(paletteColors.emerald800, desktopChipRecipes.dark.edge),
      color: paletteColors.emerald200,
    });
    expect(
      referenceChipColors(
        {
          palette: paletteColors,
          desktop: desktopColors.midnight,
          chip: desktopChipRecipes.midnight,
        },
        "terminal_excerpt",
      ),
    ).toEqual({
      backgroundColor: withAlpha(paletteColors.emerald500, desktopChipRecipes.midnight.fill),
      borderColor: withAlpha(paletteColors.emerald800, desktopChipRecipes.midnight.edge),
      color: paletteColors.emerald200,
    });
  });
});

describe("readComposerTrigger", () => {
  const draftWith = (text: string): AgentChatComposerDraft => ({
    segments: [createTextSegment(text, "t0")],
    attachments: [],
  });

  test("reads the trigger before the caret", () => {
    expect(readComposerTrigger(draftWith("/rev"), "t0", 4, allSupport)).toMatchObject({
      kind: "slash",
      query: "rev",
      rangeStart: 0,
      rangeEnd: 4,
    });
    expect(readComposerTrigger(draftWith("see @src/ap"), "t0", 11, allSupport)).toMatchObject({
      kind: "reference",
      query: "src/ap",
    });
    expect(readComposerTrigger(draftWith("use $li"), "t0", 7, allSupport)).toMatchObject({
      kind: "skill",
      query: "li",
    });
    expect(readComposerTrigger(draftWith("fix #log"), "t0", 8, allSupport)).toMatchObject({
      kind: "pull_request",
      query: "log",
    });
  });

  test("inserts a pull request chip that shows its number", () => {
    const draft = draftWith("see #4 now");
    const trigger = readComposerTrigger(draft, "t0", 6, allSupport);
    if (!trigger) throw new Error("Expected a pull request trigger.");
    const pullRequest = {
      number: 42,
      title: "Fix login",
      url: "https://github.com/acme/app/pull/42",
      state: "open" as const,
    };

    const result = applyComposerDraftEdit(
      draft,
      insertSuggestionEdit(trigger, { kind: "pull_request", id: "pull-request:42", pullRequest }),
    );

    expect(
      result
        ? buildComposerTokens(result.draft).map((token) =>
            token.kind === "text" ? token.text : token.label,
          )
        : null,
    ).toEqual(["see ", "#42", " now"]);
  });

  test("offers no trigger that the runtime does not support", () => {
    expect(
      readComposerTrigger(draftWith("see @src"), "t0", 8, {
        ...allSupport,
        supportsFileSearch: false,
        supportsSubagentReferences: false,
        supportsSessionOrModelMentions: false,
      }),
    ).toBeNull();
  });

  test("offers `@` for sessions also without files and subagents", () => {
    expect(
      readComposerTrigger(draftWith("see @login"), "t0", 10, {
        ...allSupport,
        supportsFileSearch: false,
        supportsSubagentReferences: false,
      }),
    ).toMatchObject({ kind: "reference", query: "login" });
  });

  test("replaces the trigger text with the chip of a picked session", () => {
    const draft = draftWith("see @login now");
    const trigger = readComposerTrigger(draft, "t0", 10, allSupport);
    if (!trigger) throw new Error("Expected a reference trigger.");
    const session = {
      workspaceId: "ws-1",
      kind: "task",
      taskId: "odt-42",
      role: "build",
      externalSessionId: "ses_9",
    } as const;
    const entry: SessionDirectoryEntry = {
      sessionId: "task:odt-42:ses_9",
      link: formatSessionLink(session),
      address: session,
      workspaceName: "Workspace",
      displayName: "Fix login bug · Builder",
      kind: "task",
      taskId: "odt-42",
      role: "build",
      runnerId: TEST_RUNNER_ID,
      runtimeKind: "opencode",
      externalSessionId: "ses_9",
      workingDirectory: "/repo",
      status: "idle",
      lastActivityAt: "2026-12-06T10:00:00.000Z",
      archived: false,
    };

    const result = applyComposerDraftEdit(
      draft,
      insertSuggestionEdit(
        trigger,
        toReferenceSuggestion({ kind: "session", id: `session:${entry.sessionId}`, entry }),
      ),
    );

    expect(result ? buildComposerTokens(result.draft) : null).toMatchObject([
      { kind: "text", text: "see " },
      {
        kind: "chip",
        chip: "session_task",
        label: "Fix login bug · Builder",
        sessionRole: "build",
      },
      { kind: "text", text: " now" },
    ]);
  });

  test("replaces the trigger text with the chosen chip", () => {
    const draft = draftWith("see @ap now");
    const trigger = readComposerTrigger(draft, "t0", 7, allSupport);
    if (!trigger) throw new Error("Expected a reference trigger.");

    const result = applyComposerDraftEdit(
      draft,
      insertSuggestionEdit(trigger, { kind: "file", id: "file:src/app.ts", file }),
    );

    expect(
      result
        ? buildComposerTokens(result.draft).map((token) =>
            token.kind === "text" ? token.text : token.label,
          )
        : null,
    ).toEqual(["see ", "app.ts", " now"]);
  });
});
