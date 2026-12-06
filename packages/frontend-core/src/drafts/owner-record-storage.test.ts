import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { type ClientStorage, createMemoryClientStorage } from "../platform/client-storage";
import {
  createOwnerRecordCodec,
  decodeOwnerKeyParts,
  nonEmptyStringSchema,
  OWNER_RECORD_TTL_MS,
} from "./owner-record-storage";

type Note = { text: string };

const PREFIX = "test:notes:v1";
const MAX_BYTES = 200;

const noteCodec = createOwnerRecordCodec<{ ownerId: string }, Note>({
  label: "note",
  maxBytes: MAX_BYTES,
  isKey: (key) => key.startsWith(`${PREFIX}:`),
  toKey: ({ ownerId }) => `${PREFIX}:${encodeURIComponent(ownerId)}`,
  parseKey: (key) => {
    const parts = decodeOwnerKeyParts(key, PREFIX, 1);
    return parts ? { ownerId: parts[0]! } : null;
  },
  toRecord: ({ ownerId }, updatedAt, notes) => ({ ownerId, updatedAt, notes }),
  recordSchema: () =>
    z
      .strictObject({
        ownerId: nonEmptyStringSchema,
        updatedAt: nonEmptyStringSchema,
        notes: z.array(z.strictObject({ text: z.string() })),
      })
      .transform(({ ownerId, updatedAt, notes }) => ({
        identity: { ownerId },
        updatedAt,
        items: notes,
      })),
});

const OWNER = `${PREFIX}:a%2Fb`;
const OTHER_OWNER = `${PREFIX}:other`;
const UPDATED_AT = "2026-09-01T10:00:00.000Z";
const NOTES: Note[] = [{ text: "Keep this." }];

const write = (storage: ClientStorage, ownerKey = OWNER, updatedAt = UPDATED_AT) =>
  noteCodec.write({ storage, ownerKey, items: NOTES, updatedAt });

const readAt = (storage: ClientStorage, ms: number, ownerKey = OWNER) =>
  noteCodec.read({ storage, ownerKey, now: new Date(Date.parse(UPDATED_AT) + ms) });

describe("owner record codec", () => {
  test("gives back the items under the owner key until the record expires", () => {
    const storage = createMemoryClientStorage();
    expect(write(storage).status).toBe("serialized");
    expect(JSON.parse(storage.getItem(OWNER)!)).toEqual({
      ownerId: "a/b",
      updatedAt: UPDATED_AT,
      notes: NOTES,
    });
    expect(readAt(storage, OWNER_RECORD_TTL_MS - 1)).toEqual({
      status: "restored",
      items: NOTES,
      updatedAt: UPDATED_AT,
    });
    expect(readAt(storage, OWNER_RECORD_TTL_MS)).toEqual({ status: "expired" });
    expect(storage.getItem(OWNER)).toBeNull();
  });

  test("reads a missing record as empty", () => {
    expect(noteCodec.read({ storage: createMemoryClientStorage(), ownerKey: OWNER })).toEqual({
      status: "empty",
    });
  });

  test.each([
    ["a record of another owner", () => storedPayload(OWNER)],
    ["invalid JSON", () => "{not-json"],
    ["an empty value", () => ""],
    ["an invalid body", () => JSON.stringify({ ownerId: "other", updatedAt: UPDATED_AT })],
    ["an empty item list", () => recordOf({ notes: [] })],
    ["an invalid date", () => recordOf({ updatedAt: "soon" })],
    ["a future date", () => recordOf({ updatedAt: "2026-09-01T10:01:00.000Z" })],
  ])("removes %s as invalid", (_name, payload) => {
    const storage = createMemoryClientStorage();
    storage.setItem(OTHER_OWNER, payload());
    expect(readAt(storage, 0, OTHER_OWNER)).toMatchObject({ status: "invalid" });
    expect(storage.getItem(OTHER_OWNER)).toBeNull();
  });

  test("removes the record when the items are too large or there is none", () => {
    const storage = createMemoryClientStorage();
    storage.setItem(OWNER, "existing");
    const large = noteCodec.write({
      storage,
      ownerKey: OWNER,
      items: [{ text: "x".repeat(MAX_BYTES) }],
      updatedAt: UPDATED_AT,
    });
    expect(large.status).toBe("oversized");
    expect(storage.getItem(OWNER)).toBeNull();

    storage.setItem(OWNER, "x".repeat(MAX_BYTES + 1));
    expect(readAt(storage, 0).status).toBe("oversized");
    expect(storage.getItem(OWNER)).toBeNull();

    write(storage);
    expect(noteCodec.write({ storage, ownerKey: OWNER, items: [], updatedAt: UPDATED_AT })).toEqual(
      { status: "empty" },
    );
    expect(storage.getItem(OWNER)).toBeNull();
  });

  test("prunes stale records of its namespace in batches from the keys of its first step", () => {
    const storage = createMemoryClientStorage();
    const now = new Date().toISOString();
    const expired = new Date(Date.now() - OWNER_RECORD_TTL_MS).toISOString();
    const staleKeys = Array.from({ length: 40 }, (_, index) => `${PREFIX}:stale-${index}`);
    for (const key of staleKeys) write(storage, key, expired);
    write(storage, OWNER, now);
    storage.setItem(OTHER_OWNER, "{not-json");
    storage.setItem("other:namespace", "{not-json");

    const cleanup = noteCodec.prune({ storage });
    let steps = 0;
    expect(cleanup.next().done).toBe(false);
    // A record that a later step reads is still checked after an earlier key goes.
    storage.removeItem(staleKeys[0]!);
    while (!cleanup.next().done) steps += 1;

    expect(steps).toBe(1);
    for (const key of [...staleKeys, OTHER_OWNER]) expect(storage.getItem(key)).toBeNull();
    expect(storage.getItem(OWNER)).not.toBeNull();
    expect(storage.getItem("other:namespace")).toBe("{not-json");
  });
});

const recordOf = (fields: { notes?: Note[]; updatedAt?: string }): string =>
  JSON.stringify({ ownerId: "other", updatedAt: UPDATED_AT, notes: NOTES, ...fields });

const storedPayload = (ownerKey: string): string => {
  const storage = createMemoryClientStorage();
  write(storage, ownerKey);
  return storage.getItem(ownerKey)!;
};
