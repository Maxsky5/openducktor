import { runnerIdSchema, runtimeKindSchema } from "@openducktor/contracts";
import type { ClientStorage } from "../platform/client-storage";
import { z } from "zod";
import type { AgentChatDraftIdentity } from "../drafts/agent-chat-draft-storage";
import {
  createOwnerRecordCodec,
  decodeOwnerKeyPart,
  type OwnerRecordCodec,
  decodeOwnerKeyParts,
  nonEmptyStringSchema,
} from "../drafts/owner-record-storage";
import { normalizeWorkingDirectory } from "../lib/working-directory";
import {
  agentSessionIdentityKey,
  parseAgentSessionIdentityKey,
  toAgentSessionIdentity,
} from "../lib/agent-session-identity";
import {
  type ChatCitationSelector,
  type ChatCitationSource,
  chatCitationSourceSchema,
} from "./chat-citations";

/** The chat whose next message carries the citations. A new-session draft has no transcript. */
export type ChatCitationOwner = Exclude<
  AgentChatDraftIdentity,
  { newSessionDraftId: string } | { memoryDraftId: string }
>;

export type PersistedChatCitation = {
  id: string;
  source: ChatCitationSource;
  selector: ChatCitationSelector;
  /** The Markdown of the passage, cut from its source when the user cited it. */
  markdown: string;
  comment: string;
  createdAt: string;
};

const SESSION_PREFIX = "openducktor:chat-citations:v2";
/** Session citations before the identity named the runner. They move to the v2 keys. */
const LEGACY_SESSION_PREFIX = "openducktor:chat-citations:v1";
const WORKSPACE_SESSION_PREFIX = "openducktor:chat-citations:workspace-session:v1";
export const CHAT_CITATION_STORAGE_MAX_BYTES = 131_072;

export const toChatCitationStorageKey = (owner: ChatCitationOwner): string => {
  const workspaceId = encodeURIComponent(owner.workspaceId);
  return "workspaceSessionId" in owner
    ? `${WORKSPACE_SESSION_PREFIX}:${workspaceId}:${encodeURIComponent(owner.workspaceSessionId)}`
    : `${SESSION_PREFIX}:${workspaceId}:${agentSessionIdentityKey(owner)}`;
};

const isChatCitationStorageKey = (key: string): boolean =>
  key.startsWith(`${SESSION_PREFIX}:`) || key.startsWith(`${WORKSPACE_SESSION_PREFIX}:`);

export const parseChatCitationStorageKey = (key: string): ChatCitationOwner | null => {
  const workspace = decodeOwnerKeyParts(key, WORKSPACE_SESSION_PREFIX, 2);
  if (workspace) return { workspaceId: workspace[0]!, workspaceSessionId: workspace[1]! };
  if (!key.startsWith(`${SESSION_PREFIX}:`)) return null;
  const rest = key.slice(SESSION_PREFIX.length + 1);
  const separator = rest.indexOf(":");
  if (separator < 0) return null;
  const workspaceId = decodeOwnerKeyPart(rest.slice(0, separator));
  const session = parseAgentSessionIdentityKey(rest.slice(separator + 1));
  return workspaceId && session ? { workspaceId, ...session } : null;
};

const citationSchema = z.strictObject({
  id: nonEmptyStringSchema,
  source: chatCitationSourceSchema,
  selector: z.strictObject({
    quote: nonEmptyStringSchema,
    occurrence: z.number().int().nonnegative(),
  }),
  markdown: nonEmptyStringSchema,
  comment: z.string(),
  createdAt: nonEmptyStringSchema,
});
const recordFields = {
  workspaceId: nonEmptyStringSchema,
  updatedAt: nonEmptyStringSchema,
  citations: z.array(citationSchema),
};
const sessionRecordSchema = z
  .strictObject({
    ...recordFields,
    version: z.literal(2),
    session: z.strictObject({
      runnerId: runnerIdSchema,
      externalSessionId: nonEmptyStringSchema,
      runtimeKind: runtimeKindSchema,
      workingDirectory: nonEmptyStringSchema,
    }),
  })
  .transform(({ workspaceId, session, updatedAt, citations }) => ({
    identity: { workspaceId, ...session },
    updatedAt,
    items: citations,
  }));
const workspaceSessionRecordSchema = z
  .strictObject({
    ...recordFields,
    version: z.literal(1),
    workspaceSessionId: nonEmptyStringSchema,
  })
  .transform(({ workspaceId, workspaceSessionId, updatedAt, citations }) => ({
    identity: { workspaceId, workspaceSessionId },
    updatedAt,
    items: citations,
  }));

const currentChatCitationCodec = createOwnerRecordCodec<ChatCitationOwner, PersistedChatCitation>({
  label: "chat citation",
  maxBytes: CHAT_CITATION_STORAGE_MAX_BYTES,
  isKey: isChatCitationStorageKey,
  toKey: toChatCitationStorageKey,
  parseKey: parseChatCitationStorageKey,
  toRecord: (owner, updatedAt, citations) =>
    "workspaceSessionId" in owner
      ? {
          version: 1,
          workspaceId: owner.workspaceId,
          workspaceSessionId: owner.workspaceSessionId,
          updatedAt,
          citations,
        }
      : {
          version: 2,
          workspaceId: owner.workspaceId,
          session: toAgentSessionIdentity(owner),
          updatedAt,
          citations,
        },
  recordSchema: (owner) =>
    "workspaceSessionId" in owner ? workspaceSessionRecordSchema : sessionRecordSchema,
});

/** A session owner of the v1 keys, before the identity named the runner. */
type LegacyChatCitationOwner = Omit<
  Extract<ChatCitationOwner, { externalSessionId: string }>,
  "runnerId"
>;

const toLegacyKey = ({
  workspaceId,
  externalSessionId,
  runtimeKind,
  workingDirectory,
}: LegacyChatCitationOwner): string =>
  `${LEGACY_SESSION_PREFIX}:${encodeURIComponent(workspaceId)}:${encodeURIComponent(externalSessionId)}|${encodeURIComponent(runtimeKind)}|${encodeURIComponent(normalizeWorkingDirectory(workingDirectory))}`;

const parseLegacyKey = (key: string): LegacyChatCitationOwner | null => {
  if (!key.startsWith(`${LEGACY_SESSION_PREFIX}:`)) return null;
  const rest = key.slice(LEGACY_SESSION_PREFIX.length + 1);
  const separator = rest.indexOf(":");
  if (separator < 0) return null;
  const workspaceId = decodeOwnerKeyPart(rest.slice(0, separator));
  const parts = rest
    .slice(separator + 1)
    .split("|")
    .map(decodeOwnerKeyPart);
  const [externalSessionId, kind, directory] = parts;
  const runtimeKind = runtimeKindSchema.safeParse(kind);
  const workingDirectory = directory ? normalizeWorkingDirectory(directory) : "";
  if (parts.length !== 3 || !workspaceId || !externalSessionId || !runtimeKind.success) {
    return null;
  }
  return workingDirectory
    ? { workspaceId, externalSessionId, runtimeKind: runtimeKind.data, workingDirectory }
    : null;
};

const legacyChatCitationCodec = createOwnerRecordCodec<
  LegacyChatCitationOwner,
  PersistedChatCitation
>({
  label: "chat citation",
  maxBytes: CHAT_CITATION_STORAGE_MAX_BYTES,
  isKey: (key) => key.startsWith(`${LEGACY_SESSION_PREFIX}:`),
  toKey: toLegacyKey,
  parseKey: parseLegacyKey,
  toRecord: ({ workspaceId, ...session }, updatedAt, citations) => ({
    version: 1,
    workspaceId,
    session,
    updatedAt,
    citations,
  }),
  recordSchema: () =>
    z
      .strictObject({
        ...recordFields,
        version: z.literal(1),
        session: z.strictObject({
          externalSessionId: nonEmptyStringSchema,
          runtimeKind: runtimeKindSchema,
          workingDirectory: nonEmptyStringSchema,
        }),
      })
      .transform(({ workspaceId, session, updatedAt, citations }) => ({
        identity: { workspaceId, ...session },
        updatedAt,
        items: citations,
      })),
});

/** A session owner of the v2 keys. */
type ChatCitationSessionOwner = Extract<ChatCitationOwner, { externalSessionId: string }>;

/**
 * Moves the v1 citations of one session to its v2 key, with the runner that the session names.
 * Moved citations do not replace v2 citations. The v1 key stays when its v2 record is too large,
 * and the function throws.
 */
export const moveLegacyChatCitations = ({
  storage,
  owner,
  now = new Date(),
}: {
  storage: Pick<ClientStorage, "getItem" | "setItem" | "removeItem">;
  owner: ChatCitationSessionOwner;
  now?: Date;
}): void => {
  const { runnerId: _runnerId, ...legacyOwner } = owner;
  const key = toLegacyKey(legacyOwner);
  // The read removes an invalid or expired record.
  const result = legacyChatCitationCodec.read({ storage, ownerKey: key, now });
  if (result.status !== "restored") return;
  const nextKey = toChatCitationStorageKey(owner);
  if (storage.getItem(nextKey) === null) {
    const written = currentChatCitationCodec.write({
      storage,
      ownerKey: nextKey,
      items: result.items,
      updatedAt: result.updatedAt,
    });
    if (written.status !== "serialized") {
      throw new Error(`Could not move the cited passages of "${key}": they are too large to save.`);
    }
  }
  storage.removeItem(key);
};

/**
 * The citation storage rules. The citation store saves through it. Its cleanup also removes v1
 * records when they are expired or invalid. A valid v1 record stays until its session opens.
 */
export const chatCitationCodec: OwnerRecordCodec<PersistedChatCitation> = {
  ...currentChatCitationCodec,
  prune: function* (input) {
    yield* currentChatCitationCodec.prune(input);
    yield* legacyChatCitationCodec.prune(input);
  },
};
