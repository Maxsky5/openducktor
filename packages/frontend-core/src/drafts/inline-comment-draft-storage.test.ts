import { describe, expect, test } from "bun:test";
import { createMemoryClientStorage } from "../platform/client-storage";
import {
  inlineCommentDraftCodec,
  type PersistedInlineCommentDraft,
  toInlineCommentDraftStorageKey,
} from "./inline-comment-draft-storage";

const buildComment = (
  overrides: Partial<PersistedInlineCommentDraft> = {},
): PersistedInlineCommentDraft => ({
  id: "comment-1",
  filePath: "packages/frontend/src/alpha.ts",
  diffScope: "uncommitted",
  side: "new",
  startLine: 12,
  endLine: 15,
  text: "Keep this branch explicit.",
  codeContext: [
    { lineNumber: 12, text: "removed one", isSelected: true },
    { lineNumber: 13, text: "removed two", isSelected: true },
  ],
  language: "ts",
  createdAt: 1_700_000_000_000,
  ...overrides,
});

describe.each([
  { workspaceId: "workspace:one", taskId: "task/one" },
  { workspaceId: "workspace:one", workspaceSessionId: "task/one" },
])("inline comment draft storage for %j", (identity) => {
  const OWNER = toInlineCommentDraftStorageKey(identity);

  test("round-trips comments under an encoded workspace and owner key", () => {
    const storage = createMemoryClientStorage();
    const comments = [buildComment()];
    const updatedAt = "2026-09-18T10:00:00.000Z";

    expect(
      inlineCommentDraftCodec.write({ storage, ownerKey: OWNER, items: comments, updatedAt })
        .status,
    ).toBe("serialized");
    expect(JSON.parse(storage.getItem(OWNER)!)).toEqual({
      version: 1,
      ...identity,
      updatedAt,
      comments,
    });
    expect(
      inlineCommentDraftCodec.read({ storage, ownerKey: OWNER, now: new Date(updatedAt) }),
    ).toEqual({ status: "restored", items: comments, updatedAt });
  });

  test.each([
    ["inverted", { startLine: 5, endLine: 2 }],
    ["non-positive", { startLine: 0, endLine: 2 }],
    ["negative context", { codeContext: [{ lineNumber: -1, text: "stale", isSelected: true }] }],
  ])("rejects %s line numbers", (_name, overrides) => {
    const storage = createMemoryClientStorage();
    storage.setItem(
      OWNER,
      JSON.stringify({
        version: 1,
        ...identity,
        updatedAt: new Date().toISOString(),
        comments: [buildComment(overrides)],
      }),
    );
    expect(inlineCommentDraftCodec.read({ storage, ownerKey: OWNER })).toMatchObject({
      status: "invalid",
    });
    expect(storage.getItem(OWNER)).toBeNull();
  });
});

test("keeps legacy task records separate from workspace sessions with matching IDs", () => {
  const taskKey = "openducktor:git-diff-comments:v1:workspace%3Aone:task%2Fone";
  const workspaceKey =
    "openducktor:git-diff-comments:workspace-session:v1:workspace%3Aone:task%2Fone";
  const updatedAt = "2026-10-08T00:00:00.000Z";
  const now = new Date(updatedAt);
  const legacy = JSON.stringify({
    version: 1,
    workspaceId: "workspace:one",
    taskId: "task/one",
    updatedAt,
    comments: [buildComment()],
  });
  const storage = createMemoryClientStorage();
  storage.setItem(taskKey, legacy);
  storage.setItem(workspaceKey, legacy);
  expect(inlineCommentDraftCodec.read({ storage, ownerKey: taskKey, now }).status).toBe("restored");
  expect(inlineCommentDraftCodec.read({ storage, ownerKey: workspaceKey, now }).status).toBe(
    "invalid",
  );

  inlineCommentDraftCodec.write({
    storage,
    ownerKey: workspaceKey,
    items: [buildComment()],
    updatedAt,
  });
  const workspaceRecord = storage.getItem(workspaceKey)!;
  expect(JSON.parse(workspaceRecord)).toEqual({
    version: 1,
    workspaceId: "workspace:one",
    workspaceSessionId: "task/one",
    updatedAt,
    comments: [buildComment()],
  });
  storage.setItem(taskKey, workspaceRecord);
  expect(inlineCommentDraftCodec.read({ storage, ownerKey: taskKey, now }).status).toBe("invalid");
});
