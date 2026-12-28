import type { ClientStorage } from "../platform/client-storage";
import {
  formatModelMention,
  modelMentions,
  pullRequestReferenceSchema,
  runnerIdSchema,
  runtimeKindSchema,
  sessionAddressSchema,
  skillDescriptorSchema,
  slashCommandDescriptorSchema,
  subagentDescriptorSchema,
} from "@openducktor/contracts";
import { z } from "zod";
import {
  type AgentSessionIdentityLike,
  agentSessionIdentityKey,
  parseAgentSessionIdentityKey,
} from "../lib/agent-session-identity";
import { normalizeWorkingDirectory } from "../lib/working-directory";
import { buildComposerAttachmentFromPath } from "./agent-chat-attachments";
import {
  type AgentChatComposerAttachment,
  type AgentChatComposerDraft,
  createModelMentionSegment,
  createTextSegment,
  type AgentChatComposerSegment,
} from "./agent-chat-composer-draft";
import { draftHasMeaningfulContent } from "./agent-chat-composer-message-parts";

export type AgentChatDraftSessionIdentity = AgentSessionIdentityLike & {
  workspaceId: string;
};
export type AgentChatDraftIdentity =
  | AgentChatDraftSessionIdentity
  | {
      workspaceId: string;
      workspaceSessionId: string;
    }
  | {
      workspaceId: string;
      newSessionDraftId: string;
    };

type PersistedAgentChatDraftAttachment = z.infer<typeof attachmentSchema>;

export type SerializedAgentChatDraftResult =
  | { status: "empty" }
  | { status: "unpersistable_attachments" }
  | { status: "oversized"; byteLength: number }
  | { status: "serialized"; payload: string; byteLength: number };

type RestoredAgentChatDraft = {
  taskId: string | null;
  updatedAt: string;
  draft: AgentChatComposerDraft;
};

export type AgentChatDraftStorageReadResult =
  | { status: "empty" }
  | { status: "restored"; value: RestoredAgentChatDraft }
  | { status: "invalid"; reason: string }
  | { status: "expired" }
  | { status: "oversized"; byteLength: number };

const AGENT_CHAT_DRAFT_STORAGE_PREFIX = "openducktor:agent-chat:draft:v3";
/** Session drafts before the identity named the runner. They move to the v3 keys. */
const LEGACY_AGENT_CHAT_DRAFT_STORAGE_PREFIX = "openducktor:agent-chat:draft:v2";
const WORKSPACE_CHAT_DRAFT_STORAGE_PREFIX = "openducktor:workspace-chat:draft:v1";
const NEW_SESSION_CHAT_DRAFT_STORAGE_PREFIX = "openducktor:new-session-chat:draft:v1";
export const AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES = 20_480;
export const AGENT_CHAT_DRAFT_STORAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const encoder = new TextEncoder();
const ATTACHMENT_KINDS = ["image", "audio", "video", "pdf"] as const;
const FILE_REFERENCE_KINDS = ["directory", "css", "code", "image", "video", "default"] as const;

const nonEmptyStringSchema = z
  .string()
  .refine((value) => value.trim().length > 0, { message: "String must contain non-whitespace." });
const attachmentKindSchema = z.enum(ATTACHMENT_KINDS);
const fileReferenceKindSchema = z.enum(FILE_REFERENCE_KINDS);
const attachmentMetadata = z.object({
  id: nonEmptyStringSchema,
  name: nonEmptyStringSchema,
  kind: attachmentKindSchema,
  mime: z.string().optional(),
});
const attachmentSchema = z.union([
  attachmentMetadata.extend({ path: nonEmptyStringSchema, deviceFileId: z.never().optional() }),
  attachmentMetadata.extend({ deviceFileId: z.uuid(), path: z.never().optional() }),
]);
const fileReferenceSchema = z.object({
  id: nonEmptyStringSchema,
  path: nonEmptyStringSchema,
  name: nonEmptyStringSchema,
  kind: fileReferenceKindSchema,
});
const textSegmentSchema = z.object({
  id: nonEmptyStringSchema,
  kind: z.literal("text"),
  text: z.string(),
});
const slashCommandSegmentSchema = z.object({
  id: nonEmptyStringSchema,
  kind: z.literal("slash_command"),
  command: slashCommandDescriptorSchema,
});
const fileReferenceSegmentSchema = z.object({
  id: nonEmptyStringSchema,
  kind: z.literal("file_reference"),
  file: fileReferenceSchema,
});
const skillReferenceSegmentSchema = z.object({
  id: nonEmptyStringSchema,
  kind: z.literal("skill_mention"),
  skill: skillDescriptorSchema,
});
const subagentReferenceSegmentSchema = z.object({
  id: nonEmptyStringSchema,
  kind: z.literal("subagent_reference"),
  subagent: subagentDescriptorSchema,
});
const positiveIntegerRowSchema = z.number().int().min(1);
const terminalExcerptSchema = z
  .object({
    terminalName: z.string(),
    firstRow: positiveIntegerRowSchema,
    lastRow: positiveIntegerRowSchema,
    text: z.string().min(1),
  })
  .refine((excerpt) => excerpt.firstRow <= excerpt.lastRow, {
    message: "Terminal excerpt firstRow must be less than or equal to lastRow.",
  });
const terminalExcerptSegmentSchema = z.object({
  id: nonEmptyStringSchema,
  kind: z.literal("terminal_excerpt"),
  excerpt: terminalExcerptSchema,
});
const pullRequestReferenceSegmentSchema = z.object({
  id: nonEmptyStringSchema,
  kind: z.literal("pull_request_reference"),
  pullRequest: pullRequestReferenceSchema,
});

const sessionMentionSegmentSchema = z.object({
  id: nonEmptyStringSchema,
  kind: z.literal("session_mention"),
  session: sessionAddressSchema,
  label: z.string(),
});
const persistedSegmentSchema = z.discriminatedUnion("kind", [
  textSegmentSchema,
  slashCommandSegmentSchema,
  fileReferenceSegmentSchema,
  skillReferenceSegmentSchema,
  subagentReferenceSegmentSchema,
  terminalExcerptSegmentSchema,
  pullRequestReferenceSegmentSchema,
  sessionMentionSegmentSchema,
]);
const persistedComposerDraftSchema = z.object({
  segments: z.array(persistedSegmentSchema),
  attachments: z.array(attachmentSchema),
});

type PersistedComposerDraft = z.infer<typeof persistedComposerDraftSchema>;

const toPersistedComposerDraft = (draft: AgentChatComposerDraft): PersistedComposerDraft | null => {
  const attachments: PersistedAgentChatDraftAttachment[] = [];
  for (const attachment of draft.attachments ?? []) {
    const persistedAttachment = toPersistedAttachment(attachment);
    if (!persistedAttachment) return null;
    attachments.push(persistedAttachment);
  }
  const segments = draft.segments.map((segment) =>
    segment.kind === "model_mention"
      ? createTextSegment(formatModelMention(segment.target), segment.id)
      : segment,
  );
  return { segments, attachments };
};

const restorePersistedComposerDraft = (
  persisted: PersistedComposerDraft,
): AgentChatComposerDraft | null => {
  const segments: AgentChatComposerSegment[] = persisted.segments.map((segment) => {
    if (segment.kind !== "text" || !segment.text.startsWith("model:")) return segment;
    const [mention] = modelMentions(segment.text);
    return mention?.start === 0 && mention.end === segment.text.length
      ? createModelMentionSegment(mention.target, segment.id)
      : segment;
  });
  const attachments: AgentChatComposerAttachment[] = [];
  for (const attachmentValue of persisted.attachments) {
    const attachment = parseAttachment(attachmentValue);
    if (!attachment) return null;
    attachments.push(attachment);
  }
  return { segments, attachments };
};

const legacyAgentChatDraftPayloadSchema = z.object({
  version: z.literal(2),
  workspaceId: nonEmptyStringSchema,
  externalSessionId: nonEmptyStringSchema,
  runtimeKind: runtimeKindSchema,
  workingDirectory: nonEmptyStringSchema,
  taskId: nonEmptyStringSchema,
  updatedAt: nonEmptyStringSchema,
  draft: persistedComposerDraftSchema,
});

const persistedAgentChatDraftPayloadSchema = z.object({
  version: z.literal(3),
  workspaceId: nonEmptyStringSchema,
  runnerId: runnerIdSchema,
  externalSessionId: nonEmptyStringSchema,
  runtimeKind: runtimeKindSchema,
  workingDirectory: nonEmptyStringSchema,
  taskId: nonEmptyStringSchema,
  updatedAt: nonEmptyStringSchema,
  draft: persistedComposerDraftSchema,
});

const persistedWorkspaceChatDraftPayloadSchema = z.object({
  version: z.literal(1),
  workspaceId: nonEmptyStringSchema,
  workspaceSessionId: nonEmptyStringSchema,
  taskId: z.null(),
  updatedAt: nonEmptyStringSchema,
  draft: persistedComposerDraftSchema,
});

const persistedNewSessionChatDraftPayloadSchema = z.object({
  version: z.literal(1),
  workspaceId: nonEmptyStringSchema,
  newSessionDraftId: nonEmptyStringSchema,
  taskId: z.null(),
  updatedAt: nonEmptyStringSchema,
  draft: persistedComposerDraftSchema,
});

export const toAgentChatDraftStorageKey = (identity: AgentChatDraftIdentity): string => {
  if ("newSessionDraftId" in identity) {
    return `${NEW_SESSION_CHAT_DRAFT_STORAGE_PREFIX}:${encodeURIComponent(identity.workspaceId)}:${encodeURIComponent(identity.newSessionDraftId)}`;
  }
  if ("workspaceSessionId" in identity) {
    return `${WORKSPACE_CHAT_DRAFT_STORAGE_PREFIX}:${encodeURIComponent(identity.workspaceId)}:${encodeURIComponent(identity.workspaceSessionId)}`;
  }
  return `${AGENT_CHAT_DRAFT_STORAGE_PREFIX}:${encodeURIComponent(
    identity.workspaceId,
  )}:${agentSessionIdentityKey(identity)}`;
};

export const isAgentChatDraftStorageKey = (key: string): boolean =>
  key.startsWith(`${AGENT_CHAT_DRAFT_STORAGE_PREFIX}:`) ||
  key.startsWith(`${WORKSPACE_CHAT_DRAFT_STORAGE_PREFIX}:`) ||
  key.startsWith(`${NEW_SESSION_CHAT_DRAFT_STORAGE_PREFIX}:`);

export const measureAgentChatDraftPayloadBytes = (payload: string): number =>
  encoder.encode(payload).byteLength;

const toPersistedAttachment = (
  attachment: AgentChatComposerAttachment,
): PersistedAgentChatDraftAttachment | null => {
  const { id, name, kind, mime, path, deviceFileId } = attachment;
  const metadata = { id, name, kind, ...(mime && { mime }) };
  if (deviceFileId) return { ...metadata, deviceFileId };
  return path ? { ...metadata, path } : null;
};

export const serializeAgentChatDraftPayload = ({
  identity,
  taskId,
  draft,
  updatedAt,
}: {
  identity: AgentChatDraftIdentity;
  taskId: string | null;
  draft: AgentChatComposerDraft;
  updatedAt: string;
}): SerializedAgentChatDraftResult => {
  if (!draftHasMeaningfulContent(draft)) {
    return { status: "empty" };
  }

  const persistedDraft = toPersistedComposerDraft(draft);
  if (!persistedDraft) {
    return { status: "unpersistable_attachments" };
  }

  const owner =
    "newSessionDraftId" in identity
      ? {
          version: 1,
          workspaceId: identity.workspaceId,
          newSessionDraftId: identity.newSessionDraftId,
          taskId: null,
        }
      : "workspaceSessionId" in identity
        ? {
            version: 1,
            workspaceId: identity.workspaceId,
            workspaceSessionId: identity.workspaceSessionId,
            taskId: null,
          }
        : {
            version: 3,
            workspaceId: identity.workspaceId,
            runnerId: identity.runnerId,
            externalSessionId: identity.externalSessionId,
            runtimeKind: identity.runtimeKind,
            workingDirectory: normalizeWorkingDirectory(identity.workingDirectory),
            taskId,
          };
  const payload = {
    ...owner,
    updatedAt,
    draft: persistedDraft,
  };
  const serialized = JSON.stringify(payload);
  const byteLength = measureAgentChatDraftPayloadBytes(serialized);
  if (byteLength > AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES) {
    return { status: "oversized", byteLength };
  }

  return { status: "serialized", payload: serialized, byteLength };
};

const parseAttachment = (
  value: z.infer<typeof attachmentSchema>,
): AgentChatComposerAttachment | null => {
  const { id, name, kind, mime, deviceFileId } = value;
  const metadata = { name, kind, ...(mime && { mime }) };
  if (deviceFileId) return { id, ...metadata, deviceFileId };
  if (!value.path) return null;
  const attachment = buildComposerAttachmentFromPath(value.path, metadata);
  return attachment ? { ...attachment, id } : null;
};

const parseAgentChatDraftPayload = ({
  raw,
  identity,
  now,
}: {
  raw: string | null;
  identity: AgentChatDraftIdentity;
  now: Date;
}): AgentChatDraftStorageReadResult => {
  if (!raw) {
    return { status: "empty" };
  }

  const byteLength = measureAgentChatDraftPayloadBytes(raw);
  if (byteLength > AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES) {
    return { status: "oversized", byteLength };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return { status: "invalid", reason: "Stored chat draft is not valid JSON." };
  }

  const parsed = z
    .union([
      persistedAgentChatDraftPayloadSchema,
      persistedWorkspaceChatDraftPayloadSchema,
      persistedNewSessionChatDraftPayloadSchema,
    ])
    .safeParse(parsedJson);
  if (!parsed.success) {
    return { status: "invalid", reason: "Stored chat draft body is invalid." };
  }

  const payload = parsed.data;
  const parsedIdentity: AgentChatDraftIdentity =
    payload.version === 3
      ? {
          workspaceId: payload.workspaceId,
          runnerId: payload.runnerId,
          externalSessionId: payload.externalSessionId,
          runtimeKind: payload.runtimeKind,
          workingDirectory: payload.workingDirectory,
        }
      : "newSessionDraftId" in payload
        ? {
            workspaceId: payload.workspaceId,
            newSessionDraftId: payload.newSessionDraftId,
          }
        : {
            workspaceId: payload.workspaceId,
            workspaceSessionId: payload.workspaceSessionId,
          };
  if (
    parsedIdentity.workspaceId !== identity.workspaceId ||
    toAgentChatDraftStorageKey(parsedIdentity) !== toAgentChatDraftStorageKey(identity)
  ) {
    return { status: "invalid", reason: "Stored chat draft identity does not match the key." };
  }
  const updatedAtMs = Date.parse(payload.updatedAt);
  if (!Number.isFinite(updatedAtMs)) {
    return { status: "invalid", reason: "Stored chat draft update date is invalid." };
  }
  const ageMs = now.getTime() - updatedAtMs;
  if (ageMs < 0) {
    return { status: "invalid", reason: "Stored chat draft update date is in the future." };
  }
  if (ageMs >= AGENT_CHAT_DRAFT_STORAGE_TTL_MS) {
    return { status: "expired" };
  }

  const restoredDraft = restorePersistedComposerDraft(payload.draft);
  if (!restoredDraft) {
    return { status: "invalid", reason: "Stored chat draft contains an invalid attachment." };
  }

  return {
    status: "restored",
    value: {
      taskId: payload.taskId,
      updatedAt: payload.updatedAt,
      draft: restoredDraft,
    },
  };
};

/** Reads file ownership even for expired drafts. Invalid metadata cannot name another draft. */
export const storedDeviceFileIds = (raw: string | null): string[] => {
  if (!raw?.includes('"deviceFileId"')) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  const parsed = z
    .object({ draft: z.object({ attachments: z.array(z.unknown()) }) })
    .safeParse(value);
  if (!parsed.success) return [];
  return parsed.data.draft.attachments.flatMap((attachment) => {
    const ref = z.object({ deviceFileId: z.uuid() }).safeParse(attachment);
    return ref.success ? [ref.data.deviceFileId] : [];
  });
};

const readDraftStoragePayload = (
  storage: Pick<ClientStorage, "getItem">,
  key: string,
): string | null => {
  try {
    return storage.getItem(key);
  } catch (cause) {
    throw new Error(`Failed to read message draft storage key "${key}".`, { cause });
  }
};

const removeDraftStoragePayload = (
  storage: Pick<ClientStorage, "removeItem">,
  key: string,
): void => {
  try {
    storage.removeItem(key);
  } catch (cause) {
    throw new Error(`Failed to remove message draft storage key "${key}".`, { cause });
  }
};

const decodeDraftKeyPart = (value: string): string | null => {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
};

const parseDraftStorageKeyIdentity = (key: string): AgentChatDraftIdentity | null => {
  const newSessionPrefix = `${NEW_SESSION_CHAT_DRAFT_STORAGE_PREFIX}:`;
  if (key.startsWith(newSessionPrefix)) {
    const parts = key.slice(newSessionPrefix.length).split(":");
    if (parts.length !== 2) return null;
    const workspaceId = decodeDraftKeyPart(parts[0]!);
    const newSessionDraftId = decodeDraftKeyPart(parts[1]!);
    return workspaceId && newSessionDraftId ? { workspaceId, newSessionDraftId } : null;
  }
  const workspacePrefix = `${WORKSPACE_CHAT_DRAFT_STORAGE_PREFIX}:`;
  if (key.startsWith(workspacePrefix)) {
    const parts = key.slice(workspacePrefix.length).split(":");
    if (parts.length !== 2) return null;
    const workspaceId = decodeDraftKeyPart(parts[0]!);
    const workspaceSessionId = decodeDraftKeyPart(parts[1]!);
    return workspaceId && workspaceSessionId ? { workspaceId, workspaceSessionId } : null;
  }
  const keyPrefix = `${AGENT_CHAT_DRAFT_STORAGE_PREFIX}:`;
  if (!key.startsWith(keyPrefix)) {
    return null;
  }

  const suffix = key.slice(keyPrefix.length);
  const workspaceSeparatorIndex = suffix.indexOf(":");
  if (workspaceSeparatorIndex === -1) {
    return null;
  }

  const workspaceId = decodeDraftKeyPart(suffix.slice(0, workspaceSeparatorIndex));
  const sessionIdentity = parseAgentSessionIdentityKey(suffix.slice(workspaceSeparatorIndex + 1));
  if (!workspaceId || !sessionIdentity) {
    return null;
  }

  return {
    workspaceId,
    ...sessionIdentity,
  };
};

export const writeAgentChatDraftToStorage = ({
  storage,
  identity,
  taskId,
  draft,
  updatedAt,
  beforeRemove,
}: {
  storage: Pick<ClientStorage, "setItem" | "removeItem">;
  identity: AgentChatDraftIdentity;
  taskId: string | null;
  draft: AgentChatComposerDraft;
  updatedAt: string;
  beforeRemove?: () => void;
}): SerializedAgentChatDraftResult => {
  const key = toAgentChatDraftStorageKey(identity);
  const result = serializeAgentChatDraftPayload({ identity, taskId, draft, updatedAt });
  if (result.status !== "serialized") {
    beforeRemove?.();
    removeDraftStoragePayload(storage, key);
    return result;
  }

  try {
    storage.setItem(key, result.payload);
  } catch (cause) {
    throw new Error(`Failed to persist message draft storage key "${key}".`, { cause });
  }

  return result;
};

export const readAgentChatDraftFromStorage = ({
  storage,
  identity,
  now = new Date(),
}: {
  storage: Pick<ClientStorage, "getItem" | "removeItem">;
  identity: AgentChatDraftIdentity;
  now?: Date;
}): AgentChatDraftStorageReadResult => {
  const key = toAgentChatDraftStorageKey(identity);
  const raw = readDraftStoragePayload(storage, key);
  const result = parseAgentChatDraftPayload({ raw, identity, now });
  if (result.status === "invalid" || result.status === "expired" || result.status === "oversized") {
    removeDraftStoragePayload(storage, key);
  }
  return result;
};

export const removeAgentChatDraftFromStorage = ({
  storage,
  identity,
}: {
  storage: Pick<ClientStorage, "removeItem">;
  identity: AgentChatDraftIdentity;
}): void => {
  removeDraftStoragePayload(storage, toAgentChatDraftStorageKey(identity));
};

export const cleanupExpiredAgentChatDraftStorage = ({
  storage,
  now = new Date(),
}: {
  storage: Pick<ClientStorage, "length" | "key" | "getItem" | "removeItem">;
  now?: Date;
}): void => {
  const keys: string[] = [];
  const legacyKeys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key && isAgentChatDraftStorageKey(key)) {
      keys.push(key);
    } else if (key?.startsWith(`${LEGACY_AGENT_CHAT_DRAFT_STORAGE_PREFIX}:`)) {
      legacyKeys.push(key);
    }
  }

  // A v2 draft moves when its session opens. It goes away here only when it is expired or invalid.
  for (const key of legacyKeys) {
    if (parseLegacyAgentChatDraftPayload(readDraftStoragePayload(storage, key), now) === null) {
      removeDraftStoragePayload(storage, key);
    }
  }

  for (const key of keys) {
    const raw = readDraftStoragePayload(storage, key);
    const identity = parseDraftStorageKeyIdentity(key);
    if (!identity) {
      removeDraftStoragePayload(storage, key);
      continue;
    }

    const result = parseAgentChatDraftPayload({
      raw,
      identity,
      now,
    });
    if (
      result.status === "invalid" ||
      result.status === "expired" ||
      result.status === "oversized"
    ) {
      removeDraftStoragePayload(storage, key);
    }
  }
};

/** The v2 key of a session, before the identity named the runner. */
const toLegacyAgentChatDraftStorageKey = (identity: AgentChatDraftSessionIdentity): string => {
  const sessionKey = agentSessionIdentityKey(identity);
  return `${LEGACY_AGENT_CHAT_DRAFT_STORAGE_PREFIX}:${encodeURIComponent(
    identity.workspaceId,
  )}:${sessionKey.slice(sessionKey.indexOf("|") + 1)}`;
};

/**
 * Moves the v2 draft of one session to its v3 key, with the runner that the session names. A
 * moved draft does not replace a v3 draft. The v2 key goes away after the move.
 */
export const moveLegacyAgentChatDraft = ({
  storage,
  identity,
  now = new Date(),
}: {
  storage: Pick<ClientStorage, "getItem" | "setItem" | "removeItem">;
  identity: AgentChatDraftSessionIdentity;
  now?: Date;
}): void => {
  const key = toLegacyAgentChatDraftStorageKey(identity);
  const raw = readDraftStoragePayload(storage, key);
  if (raw === null) return;
  const payload = parseLegacyAgentChatDraftPayload(raw, now);
  if (
    payload &&
    toLegacyAgentChatDraftStorageKey({ ...payload, runnerId: identity.runnerId }) === key
  ) {
    const nextKey = toAgentChatDraftStorageKey(identity);
    if (readDraftStoragePayload(storage, nextKey) === null) {
      try {
        storage.setItem(
          nextKey,
          JSON.stringify({ ...payload, version: 3, runnerId: identity.runnerId }),
        );
      } catch (cause) {
        throw new Error(`Failed to persist message draft storage key "${nextKey}".`, { cause });
      }
    }
  }
  removeDraftStoragePayload(storage, key);
};

/** A v2 session draft that is valid and not expired, else null. */
const parseLegacyAgentChatDraftPayload = (
  raw: string | null,
  now: Date,
): z.infer<typeof legacyAgentChatDraftPayloadSchema> | null => {
  if (!raw || measureAgentChatDraftPayloadBytes(raw) > AGENT_CHAT_DRAFT_STORAGE_MAX_BYTES) {
    return null;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = legacyAgentChatDraftPayloadSchema.safeParse(json);
  if (!parsed.success) return null;
  const ageMs = now.getTime() - Date.parse(parsed.data.updatedAt);
  return Number.isFinite(ageMs) && ageMs >= 0 && ageMs < AGENT_CHAT_DRAFT_STORAGE_TTL_MS
    ? parsed.data
    : null;
};
