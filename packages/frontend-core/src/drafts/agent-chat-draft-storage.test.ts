import { formatModelMention } from "@openducktor/contracts";
import {
  draftToUserMessageParts,
  userMessagePartsToComposerDraft,
  userMessageContentToComposerDraft,
} from "./agent-chat-composer-message-parts";
import { buildMessage } from "../test-support/agent-chat-transcript-fixtures";
import {
  buildUserMessageContent,
  buildQueuedMessageContent,
} from "../sessions/messages/agent-chat-user-message-content";
import { describe, expect, test } from "bun:test";
import type { JSONType } from "zod";
import { createMemoryClientStorage } from "../platform/client-storage";
import {
  type AgentChatComposerDraft,
  createComposerAttachment,
  createFileReferenceSegment,
  createModelMentionSegment,
  createSkillReferenceSegment,
  createSlashCommandSegment,
  createPullRequestReferenceSegment,
  createSubagentReferenceSegment,
  createTextSegment,
} from "./agent-chat-composer-draft";
import {
  AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES,
  type AgentChatDraftSessionIdentity,
  cleanupExpiredAgentChatDraftStorage,
  moveLegacyAgentChatDraft,
  measureAgentChatDraftPayloadBytes,
  readAgentChatDraftFromStorage,
  serializeAgentChatDraftPayload,
  toAgentChatDraftStorageKey,
  writeAgentChatDraftToStorage,
} from "./agent-chat-draft-storage";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

const identity: AgentChatDraftSessionIdentity = {
  workspaceId: "workspace:one",
  runnerId: RUNNER_ID,
  externalSessionId: "session/one",
  runtimeKind: "opencode",
  workingDirectory: "/workspace/one",
};

const command = {
  id: "compact",
  trigger: "compact",
  title: "Compact",
  hints: ["compact"],
};

const file = {
  id: "src/main.ts",
  path: "src/main.ts",
  name: "main.ts",
  kind: "code" as const,
};

const skill = {
  id: "/skills/review/SKILL.md",
  name: "review",
  path: "/skills/review/SKILL.md",
};

const subagent = {
  id: "reviewer",
  name: "reviewer",
  label: "Reviewer",
};

const buildStructuredDraft = (): AgentChatComposerDraft => ({
  segments: [
    createTextSegment("Please ", "text-1"),
    createSlashCommandSegment(command, "slash-1"),
    createTextSegment(" inspect ", "text-2"),
    createFileReferenceSegment(file, "file-1"),
    createTextSegment(" with ", "text-3"),
    createSkillReferenceSegment(skill, "skill-1"),
    createTextSegment(" and ", "text-4"),
    createSubagentReferenceSegment(subagent, "subagent-1"),
    createTextSegment(" about ", "text-5"),
    createPullRequestReferenceSegment(
      { number: 42, title: "Fix login", url: "https://github.com/acme/app/pull/42" },
      "pull-request-1",
    ),
  ],
  attachments: [
    createComposerAttachment(
      {
        name: "brief.pdf",
        kind: "pdf",
        mime: "application/pdf",
        path: "/tmp/brief.pdf",
      },
      "attachment-1",
    ),
  ],
});

const storedPayload = (draft: JSONType, overrides: Partial<AgentChatDraftSessionIdentity> = {}) =>
  JSON.stringify({
    version: 3,
    ...identity,
    taskId: "task-1",
    updatedAt: "2026-07-01T10:00:00.000Z",
    draft,
    ...overrides,
  });

describe("agent chat draft storage", () => {
  test("keeps exact ordered model targets through storage, queue edits and recall without a catalog", () => {
    const storage = createMemoryClientStorage();
    const first = {
      runtimeKind: "opencode",
      runtimeProfileId: "company",
      providerId: "team",
      modelId: 'opus:4.7"test',
    } as const;
    const second = { ...first, runtimeProfileId: "opencode" };
    const draft = {
      segments: [
        createTextSegment("@opus and "),
        createModelMentionSegment(first),
        createTextSegment(" then "),
        createModelMentionSegment(second),
        createTextSegment("."),
      ],
      attachments: [],
    };
    const now = new Date();
    writeAgentChatDraftToStorage({
      storage,
      identity,
      taskId: "one",
      draft,
      updatedAt: now.toISOString(),
    });
    expect(storage.getItem(toAgentChatDraftStorageKey(identity))).not.toContain("model_mention");
    const result = readAgentChatDraftFromStorage({ storage, identity, now });
    if (result.status !== "restored") throw new Error(result.status);
    expect(result.value.draft.segments).toEqual(draft.segments);
    const text = `@opus and ${formatModelMention(first)} then ${formatModelMention(second)}.`;
    const parts = draftToUserMessageParts(result.value.draft);
    expect(parts).toEqual([{ kind: "text", text }]);
    expect(buildQueuedMessageContent(parts).items.map((item) => item.kind)).toEqual([
      "text",
      "model",
      "text",
      "model",
      "text",
    ]);
    const nodes = buildUserMessageContent(buildMessage("user", text)).nodes ?? [];
    for (const edits of [
      userMessagePartsToComposerDraft(parts),
      userMessageContentToComposerDraft(nodes),
    ]) {
      expect(
        edits.segments
          .filter((segment) => segment.kind === "model_mention")
          .map((segment) => segment.target),
      ).toEqual([first, second]);
      expect(draftToUserMessageParts(edits)).toEqual(parts);
    }
  });
  test("round-trips a workspace chat draft with no runtime identity and isolates it from Agent Studio", () => {
    const storage = createMemoryClientStorage();
    const workspaceIdentity = { workspaceId: identity.workspaceId, workspaceSessionId: "chat/one" };
    const draft = buildStructuredDraft();
    const now = new Date();
    const result = writeAgentChatDraftToStorage({
      storage,
      identity: workspaceIdentity,
      taskId: null,
      draft,
      updatedAt: now.toISOString(),
    });
    expect(result.status).toBe("serialized");
    expect(toAgentChatDraftStorageKey(workspaceIdentity)).not.toBe(
      toAgentChatDraftStorageKey(identity),
    );
    const raw = storage.getItem(toAgentChatDraftStorageKey(workspaceIdentity))!;
    expect(JSON.parse(raw)).toMatchObject({ workspaceSessionId: "chat/one", taskId: null });
    expect(JSON.parse(raw)).not.toHaveProperty("externalSessionId");
    expect(
      readAgentChatDraftFromStorage({ storage, identity: workspaceIdentity, now }),
    ).toMatchObject({ status: "restored", value: { draft, taskId: null } });
    cleanupExpiredAgentChatDraftStorage({ storage, now });
    expect(storage.getItem(toAgentChatDraftStorageKey(workspaceIdentity))).toBe(raw);
    const other = { ...workspaceIdentity, workspaceSessionId: "chat/two" };
    storage.setItem(toAgentChatDraftStorageKey(other), raw);
    expect(readAgentChatDraftFromStorage({ storage, identity: other, now }).status).toBe("invalid");
    expect(storage.getItem(toAgentChatDraftStorageKey(workspaceIdentity))).toBe(raw);
  });
  test("builds storage keys from workspace and canonical session identity", () => {
    expect(toAgentChatDraftStorageKey(identity)).toBe(
      `openducktor:agent-chat:draft:v3:workspace%3Aone:${RUNNER_ID}|session%2Fone|opencode|%2Fworkspace%2Fone`,
    );
  });

  test("round-trips structured segments and path-backed attachment metadata", () => {
    const storage = createMemoryClientStorage();
    const draft = buildStructuredDraft();

    const writeResult = writeAgentChatDraftToStorage({
      storage,
      identity,
      taskId: "task-1",
      draft,
      updatedAt: "2026-07-01T10:00:00.000Z",
    });

    expect(writeResult.status).toBe("serialized");
    const readResult = readAgentChatDraftFromStorage({
      storage,
      identity,
      now: new Date("2026-07-02T10:00:00.000Z"),
    });

    expect(readResult.status).toBe("restored");
    if (readResult.status !== "restored") {
      throw new Error("Expected restored draft");
    }
    expect(readResult.value.draft.segments).toEqual(draft.segments);
    expect(readResult.value.draft.attachments).toEqual([
      expect.objectContaining({
        id: "attachment-1",
        path: "/tmp/brief.pdf",
        name: "brief.pdf",
        kind: "pdf",
        mime: "application/pdf",
      }),
    ]);
    expect(readResult.value.draft.attachments?.[0]?.file).toBeUndefined();
    expect(readResult.value.draft.attachments?.[0]?.previewUrl).toBeUndefined();
  });

  test("restores saved names and media types independently of the attachment path", () => {
    const audio = {
      id: "attachment-2",
      path: "/tmp/blob.bin",
      name: "recording-from-runtime",
      kind: "audio" as const,
      mime: "audio/ogg",
    };
    const storage = createMemoryClientStorage();
    const key = toAgentChatDraftStorageKey(identity);
    storage.setItem(
      key,
      storedPayload({
        segments: [{ id: "text-1", kind: "text", text: "Inspect the attachment" }],
        attachments: [
          {
            id: "attachment-1",
            path: "/repo/image.png ",
            name: "image.png ",
            kind: "image",
          },
          audio,
        ],
      }),
    );

    const result = readAgentChatDraftFromStorage({
      storage,
      identity,
      now: new Date("2026-07-02T10:00:00.000Z"),
    });

    expect(result.status).toBe("restored");
    if (result.status !== "restored") throw new Error("Expected restored draft");
    expect(result.value.draft.attachments?.[0]).toEqual(
      expect.objectContaining({ path: "/repo/image.png ", name: "image.png " }),
    );
    expect(result.value.draft.attachments?.[1]).toEqual(audio);
  });

  test("removes invalid stored payloads for only the affected key", () => {
    const storage = createMemoryClientStorage();
    const key = toAgentChatDraftStorageKey(identity);
    storage.setItem(key, "{not-json");
    storage.setItem("unrelated", "kept");

    const result = readAgentChatDraftFromStorage({
      storage,
      identity,
      now: new Date("2026-07-02T10:00:00.000Z"),
    });

    expect(result.status).toBe("invalid");
    expect(storage.getItem(key)).toBeNull();
    expect(storage.getItem("unrelated")).toBe("kept");
  });

  test("removes payloads with malformed nested reference segments", () => {
    const storage = createMemoryClientStorage();
    const key = toAgentChatDraftStorageKey(identity);
    storage.setItem(
      key,
      storedPayload({
        segments: [
          { id: "text-1", kind: "text", text: "Use " },
          { id: "skill-1", kind: "skill_mention", skill: {} },
        ],
        attachments: [],
      }),
    );

    const result = readAgentChatDraftFromStorage({
      storage,
      identity,
      now: new Date("2026-07-02T10:00:00.000Z"),
    });

    expect(result.status).toBe("invalid");
    expect(storage.getItem(key)).toBeNull();
  });

  test("removes payloads whose canonical session identity does not match the key", () => {
    const storage = createMemoryClientStorage();
    const key = toAgentChatDraftStorageKey(identity);
    storage.setItem(
      key,
      storedPayload(
        {
          segments: [{ id: "text-1", kind: "text", text: "wrong workspace" }],
          attachments: [],
        },
        { workingDirectory: "/another/workspace" },
      ),
    );

    const result = readAgentChatDraftFromStorage({
      storage,
      identity,
      now: new Date("2026-07-02T10:00:00.000Z"),
    });

    expect(result.status).toBe("invalid");
    expect(storage.getItem(key)).toBeNull();
  });

  test("removes drafts older than seven days during restore", () => {
    const storage = createMemoryClientStorage();
    const key = toAgentChatDraftStorageKey(identity);
    writeAgentChatDraftToStorage({
      storage,
      identity,
      taskId: "task-1",
      draft: { segments: [createTextSegment("old", "text-1")], attachments: [] },
      updatedAt: "2026-07-01T10:00:00.000Z",
    });

    const result = readAgentChatDraftFromStorage({
      storage,
      identity,
      now: new Date("2026-07-08T10:00:00.000Z"),
    });

    expect(result.status).toBe("expired");
    expect(storage.getItem(key)).toBeNull();
  });

  test("removes drafts with future update dates during restore", () => {
    const storage = createMemoryClientStorage();
    const key = toAgentChatDraftStorageKey(identity);
    writeAgentChatDraftToStorage({
      storage,
      identity,
      taskId: "task-1",
      draft: { segments: [createTextSegment("future", "text-1")], attachments: [] },
      updatedAt: "2026-07-09T10:00:01.000Z",
    });

    const result = readAgentChatDraftFromStorage({
      storage,
      identity,
      now: new Date("2026-07-09T10:00:00.000Z"),
    });

    expect(result.status).toBe("invalid");
    expect(storage.getItem(key)).toBeNull();
  });

  test("persists payloads at the size boundary and removes stale payloads above it", () => {
    const storage = createMemoryClientStorage();
    const key = toAgentChatDraftStorageKey(identity);
    const buildDraft = (textLength: number): AgentChatComposerDraft => ({
      segments: [createTextSegment("x".repeat(textLength), "text-1")],
      attachments: [],
    });
    const smallest = serializeAgentChatDraftPayload({
      identity,
      taskId: "task-1",
      draft: buildDraft(1),
      updatedAt: "2026-07-01T10:00:00.000Z",
    });
    if (smallest.status !== "serialized") throw new Error(smallest.status);
    // Each more character adds one byte to the payload.
    const boundaryLength = AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES - smallest.byteLength + 1;

    const boundaryResult = writeAgentChatDraftToStorage({
      storage,
      identity,
      taskId: "task-1",
      draft: buildDraft(boundaryLength),
      updatedAt: "2026-07-01T10:00:00.000Z",
    });
    expect(boundaryResult.status).toBe("serialized");
    expect(storage.getItem(key)).not.toBeNull();
    expect(measureAgentChatDraftPayloadBytes(storage.getItem(key) ?? "")).toBeLessThanOrEqual(
      AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES,
    );

    const oversizedResult = writeAgentChatDraftToStorage({
      storage,
      identity,
      taskId: "task-1",
      draft: buildDraft(boundaryLength + 1),
      updatedAt: "2026-07-01T10:00:00.000Z",
    });
    expect(oversizedResult.status).toBe("oversized");
    expect(storage.getItem(key)).toBeNull();
  });

  test("cleanup scans only chat draft keys", () => {
    const storage = createMemoryClientStorage();
    const expiredIdentity = { ...identity, externalSessionId: "expired" };
    const freshIdentity = { ...identity, externalSessionId: "fresh" };
    writeAgentChatDraftToStorage({
      storage,
      identity: expiredIdentity,
      taskId: "task-1",
      draft: { segments: [createTextSegment("old", "text-1")], attachments: [] },
      updatedAt: "2026-07-01T10:00:00.000Z",
    });
    writeAgentChatDraftToStorage({
      storage,
      identity: freshIdentity,
      taskId: "task-2",
      draft: { segments: [createTextSegment("fresh", "text-1")], attachments: [] },
      updatedAt: "2026-07-08T09:00:00.000Z",
    });
    storage.setItem("openducktor:other-feature", "keep");

    cleanupExpiredAgentChatDraftStorage({
      storage,
      now: new Date("2026-07-08T10:00:00.000Z"),
    });

    expect(storage.getItem(toAgentChatDraftStorageKey(expiredIdentity))).toBeNull();
    expect(storage.getItem(toAgentChatDraftStorageKey(freshIdentity))).not.toBeNull();
    expect(storage.getItem("openducktor:other-feature")).toBe("keep");
  });
});

describe("legacy agent chat draft move", () => {
  const LEGACY_KEY =
    "openducktor:agent-chat:draft:v2:workspace%3Aone:session%2Fone|opencode|%2Fworkspace%2Fone";
  const now = new Date("2026-07-02T10:00:00.000Z");
  const legacyPayload = (text: string, updatedAt = "2026-07-01T10:00:00.000Z") =>
    JSON.stringify({
      version: 2,
      workspaceId: identity.workspaceId,
      externalSessionId: identity.externalSessionId,
      runtimeKind: identity.runtimeKind,
      workingDirectory: identity.workingDirectory,
      taskId: "task-1",
      updatedAt,
      draft: { segments: [{ id: "text-1", kind: "text", text }], attachments: [] },
    });
  const move = (storage: ReturnType<typeof createMemoryClientStorage>) =>
    moveLegacyAgentChatDraft({ storage, identity, now });

  test("moves a draft to the key of its runner and removes the old key", () => {
    const storage = createMemoryClientStorage();
    storage.setItem(LEGACY_KEY, legacyPayload("Keep me"));

    move(storage);

    expect(storage.getItem(LEGACY_KEY)).toBeNull();
    expect(JSON.parse(storage.getItem(toAgentChatDraftStorageKey(identity)) ?? "{}")).toMatchObject(
      { version: 3, runnerId: RUNNER_ID, taskId: "task-1" },
    );
    expect(readAgentChatDraftFromStorage({ storage, identity, now })).toMatchObject({
      status: "restored",
      value: { taskId: "task-1", draft: { segments: [{ text: "Keep me" }] } },
    });
  });

  test("keeps a valid draft in its cleanup and removes an expired one", () => {
    const storage = createMemoryClientStorage();
    const otherKey = LEGACY_KEY.replace("session%2Fone", "session%2Ftwo");
    const raw = legacyPayload("Wait");
    storage.setItem(LEGACY_KEY, raw);
    storage.setItem(
      otherKey,
      legacyPayload("Expired", "2026-06-01T10:00:00.000Z").replace("session/one", "session/two"),
    );

    cleanupExpiredAgentChatDraftStorage({ storage, now });

    expect(storage.getItem(LEGACY_KEY)).toBe(raw);
    expect(storage.getItem(otherKey)).toBeNull();
  });

  test("does not replace a newer draft", () => {
    const storage = createMemoryClientStorage();
    storage.setItem(LEGACY_KEY, legacyPayload("Old"));
    writeAgentChatDraftToStorage({
      storage,
      identity,
      taskId: "task-1",
      draft: { segments: [createTextSegment("New", "text-1")], attachments: [] },
      updatedAt: "2026-07-01T12:00:00.000Z",
    });
    const current = storage.getItem(toAgentChatDraftStorageKey(identity));

    move(storage);

    expect(storage.getItem(toAgentChatDraftStorageKey(identity))).toBe(current);
    expect(storage.getItem(LEGACY_KEY)).toBeNull();
  });

  test("drops an expired draft", () => {
    const storage = createMemoryClientStorage();
    storage.setItem(LEGACY_KEY, legacyPayload("Expired", "2026-06-01T10:00:00.000Z"));

    move(storage);

    expect(storage.length).toBe(0);
  });
});
