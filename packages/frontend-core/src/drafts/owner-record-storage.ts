import { z } from "zod";
import type { ClientStorage } from "../platform/client-storage";

/**
 * The saving rules of pending send items that live outside the composer draft, such as Git diff
 * comments and chat citations. Each owner has one record under its own key. A record expires
 * seven days after its last write and has a size limit. Its identity fields must give its key.
 */
export type OwnerRecordFormat<Identity, Item> = {
  /** Names one item in errors, for example "git diff comment". */
  label: string;
  maxBytes: number;
  isKey: (key: string) => boolean;
  toKey: (identity: Identity) => string;
  parseKey: (key: string) => Identity | null;
  /** The record that the key stores. */
  toRecord: (identity: Identity, updatedAt: string, items: readonly Item[]) => object;
  /** The record schema of the key namespace. It gives back the identity, date, and items. */
  recordSchema: (
    identity: Identity,
  ) => z.ZodType<{ identity: Identity; updatedAt: string; items: Item[] }>;
};

type OwnerRecordSerializeResult =
  | { status: "empty" }
  | { status: "serialized"; payload: string; byteLength: number }
  | { status: "oversized"; byteLength: number };

type OwnerRecordReadResult<Item> =
  | { status: "empty" }
  | { status: "restored"; items: Item[]; updatedAt: string }
  | { status: "invalid"; reason: string }
  | { status: "expired" }
  | { status: "oversized"; byteLength: number };

/** A saved string field that must hold more than whitespace. */
export const nonEmptyStringSchema = z
  .string()
  .refine((value) => value.trim().length > 0, { message: "String must contain non-whitespace." });

export const OWNER_RECORD_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CLEANUP_BATCH_SIZE = 32;
const encoder = new TextEncoder();

const measureBytes = (payload: string): number => encoder.encode(payload).byteLength;

export type OwnerRecordCodec<Item> = {
  /** Writes the items, or removes the record when there is none or they are too large. */
  write: (input: {
    storage: Pick<ClientStorage, "setItem" | "removeItem">;
    ownerKey: string;
    items: readonly Item[];
    updatedAt: string;
  }) => OwnerRecordSerializeResult;
  /** Reads the record, and removes it when it is invalid, expired, or too large. */
  read: (input: {
    storage: Pick<ClientStorage, "getItem" | "removeItem">;
    ownerKey: string;
    now?: Date;
  }) => OwnerRecordReadResult<Item>;
  /** Removes stale records in small batches without loading other owners. */
  prune: (input: {
    storage: Pick<ClientStorage, "length" | "key" | "getItem" | "removeItem">;
  }) => Generator<void>;
};

export const createOwnerRecordCodec = <Identity, Item>(
  format: OwnerRecordFormat<Identity, Item>,
): OwnerRecordCodec<Item> => {
  const { label } = format;

  const readPayload = (storage: Pick<ClientStorage, "getItem">, key: string): string | null => {
    try {
      return storage.getItem(key);
    } catch (cause) {
      throw new Error(`Failed to read ${label} storage key "${key}".`, { cause });
    }
  };

  const removePayload = (storage: Pick<ClientStorage, "removeItem">, key: string): void => {
    try {
      storage.removeItem(key);
    } catch (cause) {
      throw new Error(`Failed to remove ${label} storage key "${key}".`, { cause });
    }
  };

  const serialize = ({
    ownerKey,
    items,
    updatedAt,
  }: {
    ownerKey: string;
    items: readonly Item[];
    updatedAt: string;
  }): OwnerRecordSerializeResult => {
    if (items.length === 0) return { status: "empty" };
    const identity = format.parseKey(ownerKey);
    if (!identity) throw new Error(`Invalid ${label} storage key "${ownerKey}".`);
    const payload = JSON.stringify(format.toRecord(identity, updatedAt, items));
    const byteLength = measureBytes(payload);
    if (byteLength > format.maxBytes) return { status: "oversized", byteLength };
    return { status: "serialized", payload, byteLength };
  };

  const parse = ({
    raw,
    ownerKey,
    now,
  }: {
    raw: string | null;
    ownerKey: string;
    now: Date;
  }): OwnerRecordReadResult<Item> => {
    if (raw === null) return { status: "empty" };
    const byteLength = measureBytes(raw);
    if (byteLength > format.maxBytes) return { status: "oversized", byteLength };

    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return { status: "invalid", reason: `Stored ${label}s are not valid JSON.` };
    }
    const identity = format.parseKey(ownerKey);
    if (!identity) return { status: "invalid", reason: `Stored ${label} key is invalid.` };
    const parsed = format.recordSchema(identity).safeParse(json);
    if (!parsed.success) return { status: "invalid", reason: `Stored ${label} body is invalid.` };

    const record = parsed.data;
    if (format.toKey(record.identity) !== ownerKey) {
      return { status: "invalid", reason: `Stored ${label} identity does not match the key.` };
    }
    if (record.items.length === 0) {
      return { status: "invalid", reason: `Stored ${label} body is empty.` };
    }
    const updatedAtMs = Date.parse(record.updatedAt);
    if (!Number.isFinite(updatedAtMs)) {
      return { status: "invalid", reason: `Stored ${label} update date is invalid.` };
    }
    const ageMs = now.getTime() - updatedAtMs;
    if (ageMs < 0) {
      return { status: "invalid", reason: `Stored ${label} update date is in the future.` };
    }
    if (ageMs >= OWNER_RECORD_TTL_MS) return { status: "expired" };
    return { status: "restored", items: record.items, updatedAt: record.updatedAt };
  };

  const write: OwnerRecordCodec<Item>["write"] = ({ storage, ownerKey, items, updatedAt }) => {
    const result = serialize({ ownerKey, items, updatedAt });
    if (result.status !== "serialized") {
      removePayload(storage, ownerKey);
      return result;
    }
    try {
      storage.setItem(ownerKey, result.payload);
    } catch (cause) {
      throw new Error(`Failed to persist ${label} storage key "${ownerKey}".`, { cause });
    }
    return result;
  };

  const read: OwnerRecordCodec<Item>["read"] = ({ storage, ownerKey, now = new Date() }) => {
    const result = parse({ raw: readPayload(storage, ownerKey), ownerKey, now });
    if (
      result.status === "invalid" ||
      result.status === "expired" ||
      result.status === "oversized"
    ) {
      removePayload(storage, ownerKey);
    }
    return result;
  };

  function* prune({
    storage,
  }: {
    storage: Pick<ClientStorage, "length" | "key" | "getItem" | "removeItem">;
  }): Generator<void> {
    const keys: string[] = [];
    const length = storage.length;
    // Read keys in one step so deletions between batches cannot shift the cursor.
    for (let index = 0; index < length; index++) {
      const key = storage.key(index);
      if (key && format.isKey(key)) keys.push(key);
    }
    yield;

    for (const [index, ownerKey] of keys.entries()) {
      read({ storage, ownerKey });
      if ((index + 1) % CLEANUP_BATCH_SIZE === 0) yield;
    }
  }

  return { write, read, prune };
};

/** One decoded key part, or null when it is not valid or has only whitespace. */
export const decodeOwnerKeyPart = (part: string): string | null => {
  try {
    const decoded = decodeURIComponent(part);
    return decoded.trim().length > 0 ? decoded : null;
  } catch {
    return null;
  }
};

/** Decodes the key parts after `prefix:`, or null when the key has another shape. */
export const decodeOwnerKeyParts = (
  key: string,
  prefix: string,
  count: number,
): string[] | null => {
  if (!key.startsWith(`${prefix}:`)) return null;
  const parts = key.slice(prefix.length + 1).split(":");
  if (parts.length !== count) return null;
  const decoded: string[] = [];
  for (const part of parts) {
    const value = decodeOwnerKeyPart(part);
    if (value === null) return null;
    decoded.push(value);
  }
  return decoded;
};
