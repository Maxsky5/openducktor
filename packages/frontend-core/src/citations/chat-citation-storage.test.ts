import { describe, expect, test } from "bun:test";
import { createMemoryClientStorage } from "../platform/client-storage";
import {
  CHAT_CITATION_STORAGE_MAX_BYTES,
  chatCitationCodec,
  moveLegacyChatCitations,
  toChatCitationStorageKey,
} from "./chat-citation-storage";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";
const LEGACY_KEY = "openducktor:chat-citations:v1:workspace%3A1:session%2F1|opencode|%2Frepo";
const session = {
  externalSessionId: "session/1",
  runtimeKind: "opencode",
  workingDirectory: "/repo",
} as const;
const owner = { workspaceId: "workspace:1", runnerId: RUNNER_ID, ...session };
const citation = {
  id: "citation-1",
  source: { kind: "reply", messageId: "msg_1", textIndex: 0 },
  selector: { quote: "Step one.", occurrence: 0 },
  markdown: "Step one.",
  comment: "Why?",
  createdAt: "2026-07-01T10:00:00.000Z",
} as const;
const legacyRecord = (updatedAt = "2026-07-01T10:00:00.000Z") =>
  JSON.stringify({
    version: 1,
    workspaceId: owner.workspaceId,
    session,
    updatedAt,
    citations: [citation],
  });
const now = new Date("2026-07-02T10:00:00.000Z");
const move = (storage: ReturnType<typeof createMemoryClientStorage>) =>
  moveLegacyChatCitations({ storage, owner, now });

describe("legacy chat citation move", () => {
  test("moves citations to the key of their runner and removes the old key", () => {
    const storage = createMemoryClientStorage();
    storage.setItem(LEGACY_KEY, legacyRecord());

    move(storage);

    const ownerKey = toChatCitationStorageKey(owner);
    expect(storage.getItem(LEGACY_KEY)).toBeNull();
    expect(JSON.parse(storage.getItem(ownerKey) ?? "{}")).toMatchObject({
      version: 2,
      session: { runnerId: RUNNER_ID, ...session },
    });
    expect(chatCitationCodec.read({ storage, ownerKey, now })).toEqual({
      status: "restored",
      items: [citation],
      updatedAt: "2026-07-01T10:00:00.000Z",
    });
  });

  test("keeps valid citations in the cleanup and removes expired ones", () => {
    const storage = createMemoryClientStorage();
    const otherKey = LEGACY_KEY.replace("session%2F1", "session%2F2");
    const raw = legacyRecord(new Date().toISOString());
    storage.setItem(LEGACY_KEY, raw);
    storage.setItem(
      otherKey,
      legacyRecord("2026-01-01T10:00:00.000Z").replace("session/1", "session/2"),
    );

    for (const _step of chatCitationCodec.prune({ storage }));

    expect(storage.getItem(LEGACY_KEY)).toBe(raw);
    expect(storage.getItem(otherKey)).toBeNull();
  });

  test("does not replace newer citations", () => {
    const storage = createMemoryClientStorage();
    storage.setItem(LEGACY_KEY, legacyRecord());
    const ownerKey = toChatCitationStorageKey(owner);
    chatCitationCodec.write({
      storage,
      ownerKey,
      items: [{ ...citation, comment: "Newer" }],
      updatedAt: "2026-07-01T12:00:00.000Z",
    });
    const current = storage.getItem(ownerKey);

    move(storage);

    expect(storage.getItem(ownerKey)).toBe(current);
    expect(storage.getItem(LEGACY_KEY)).toBeNull();
  });

  test("keeps the old key and throws when the new record is too large", () => {
    const storage = createMemoryClientStorage();
    const record = (markdown: string) =>
      JSON.stringify({
        version: 1,
        workspaceId: owner.workspaceId,
        session,
        updatedAt: "2026-07-01T10:00:00.000Z",
        citations: [{ ...citation, markdown }],
      });
    // The v1 record fits the size limit, and the runner ID makes its v2 record too large.
    const raw = record("x".repeat(CHAT_CITATION_STORAGE_MAX_BYTES - record("").length - 8));
    storage.setItem(LEGACY_KEY, raw);

    expect(() => move(storage)).toThrow(
      `Could not move the cited passages of "${LEGACY_KEY}": they are too large to save.`,
    );
    expect(storage.getItem(LEGACY_KEY)).toBe(raw);
    expect(storage.getItem(toChatCitationStorageKey(owner))).toBeNull();
  });
});
