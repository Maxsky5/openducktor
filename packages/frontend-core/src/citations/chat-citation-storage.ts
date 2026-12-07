import { runtimeKindSchema } from "@openducktor/contracts";
import { z } from "zod";
import type { AgentChatDraftIdentity } from "../drafts/agent-chat-draft-storage";
import {
  createOwnerRecordCodec,
  decodeOwnerKeyPart,
  decodeOwnerKeyParts,
  nonEmptyStringSchema,
} from "../drafts/owner-record-storage";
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
export type ChatCitationOwner = Exclude<AgentChatDraftIdentity, { newSessionDraftId: string }>;

export type PersistedChatCitation = {
  id: string;
  source: ChatCitationSource;
  selector: ChatCitationSelector;
  /** The Markdown of the passage, cut from its source when the user cited it. */
  markdown: string;
  comment: string;
  createdAt: string;
};

const SESSION_PREFIX = "openducktor:chat-citations:v1";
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

const parseChatCitationStorageKey = (key: string): ChatCitationOwner | null => {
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
  version: z.literal(1),
  workspaceId: nonEmptyStringSchema,
  updatedAt: nonEmptyStringSchema,
  citations: z.array(citationSchema),
};
const sessionRecordSchema = z
  .strictObject({
    ...recordFields,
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
  }));
const workspaceSessionRecordSchema = z
  .strictObject({ ...recordFields, workspaceSessionId: nonEmptyStringSchema })
  .transform(({ workspaceId, workspaceSessionId, updatedAt, citations }) => ({
    identity: { workspaceId, workspaceSessionId },
    updatedAt,
    items: citations,
  }));

/** The citation storage rules. The citation store saves through it. */
export const chatCitationCodec = createOwnerRecordCodec<ChatCitationOwner, PersistedChatCitation>({
  label: "chat citation",
  maxBytes: CHAT_CITATION_STORAGE_MAX_BYTES,
  isKey: isChatCitationStorageKey,
  toKey: toChatCitationStorageKey,
  parseKey: parseChatCitationStorageKey,
  toRecord: (owner, updatedAt, citations) => ({
    version: 1,
    workspaceId: owner.workspaceId,
    ...("workspaceSessionId" in owner
      ? { workspaceSessionId: owner.workspaceSessionId }
      : { session: toAgentSessionIdentity(owner) }),
    updatedAt,
    citations,
  }),
  recordSchema: (owner) =>
    "workspaceSessionId" in owner ? workspaceSessionRecordSchema : sessionRecordSchema,
});
