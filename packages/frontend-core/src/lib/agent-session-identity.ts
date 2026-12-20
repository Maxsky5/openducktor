import {
  type AgentChatRef,
  type HandoffLink,
  type HandoffNativeSession,
  runnerIdSchema,
  runtimeKindSchema,
} from "@openducktor/contracts";
import { normalizeWorkingDirectory } from "./working-directory";
import type { AgentSessionIdentity } from "../types/agent-orchestrator";

export type AgentSessionIdentityLike = Pick<
  AgentSessionIdentity,
  "runnerId" | "externalSessionId" | "runtimeKind" | "workingDirectory"
>;

const SESSION_IDENTITY_KEY_SEPARATOR = "|";

const encodeSessionIdentityPart = (value: string): string => encodeURIComponent(value);

const decodeSessionIdentityPart = (value: string): string | null => {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
};

// Each store commit builds the key of each session, and many sessions share a few directories.
const encodedWorkingDirectories = new Map<string, string>();

const encodeWorkingDirectory = (workingDirectory: string): string => {
  let encoded = encodedWorkingDirectories.get(workingDirectory);
  if (encoded === undefined) {
    encoded = encodeSessionIdentityPart(normalizeWorkingDirectory(workingDirectory));
    encodedWorkingDirectories.set(workingDirectory, encoded);
  }
  return encoded;
};

/** The key `runnerId|externalSessionId|runtimeKind|workingDirectory` of a session. */
export const agentSessionIdentityKey = ({
  runnerId,
  externalSessionId,
  runtimeKind,
  workingDirectory,
}: AgentSessionIdentityLike): string =>
  `${encodeSessionIdentityPart(runnerId)}${SESSION_IDENTITY_KEY_SEPARATOR}${encodeSessionIdentityPart(externalSessionId)}${SESSION_IDENTITY_KEY_SEPARATOR}${encodeSessionIdentityPart(runtimeKind)}${SESSION_IDENTITY_KEY_SEPARATOR}${encodeWorkingDirectory(workingDirectory)}`;

export const matchesAgentSessionIdentity = (
  session: AgentSessionIdentityLike | null | undefined,
  target: AgentSessionIdentityLike | null | undefined,
): session is AgentSessionIdentityLike =>
  session !== null &&
  session !== undefined &&
  target !== null &&
  target !== undefined &&
  agentSessionIdentityKey(session) === agentSessionIdentityKey(target);

export const toAgentSessionIdentity = ({
  runnerId,
  externalSessionId,
  runtimeKind,
  workingDirectory,
}: AgentSessionIdentityLike): AgentSessionIdentity => ({
  runnerId,
  externalSessionId,
  runtimeKind,
  workingDirectory,
});

export const parseAgentSessionIdentityKey = (
  sessionKey: string | null | undefined,
): AgentSessionIdentity | null => {
  if (!sessionKey) {
    return null;
  }

  const parts = sessionKey.split(SESSION_IDENTITY_KEY_SEPARATOR);
  if (parts.length !== 4) {
    return null;
  }

  const [encodedRunnerId, encodedExternalSessionId, encodedRuntimeKind, encodedWorkingDirectory] =
    parts;
  const runnerId = runnerIdSchema.safeParse(decodeSessionIdentityPart(encodedRunnerId ?? ""));
  const externalSessionId = decodeSessionIdentityPart(encodedExternalSessionId ?? "")?.trim();
  const runtimeKind = runtimeKindSchema.safeParse(
    decodeSessionIdentityPart(encodedRuntimeKind ?? "")?.trim(),
  );
  const workingDirectory = normalizeWorkingDirectory(
    decodeSessionIdentityPart(encodedWorkingDirectory ?? "") ?? "",
  );

  if (!runnerId.success || !externalSessionId || !runtimeKind.success || !workingDirectory) {
    return null;
  }

  return {
    runnerId: runnerId.data,
    externalSessionId,
    runtimeKind: runtimeKind.data,
    workingDirectory,
  };
};

/** The session identities of the two ends of a handoff link. Both run on the runner of the link. */
export const handoffLinkIdentities = ({
  runnerId,
  from,
  to,
}: Pick<HandoffLink, "runnerId" | "from" | "to">) => ({
  from: { ...from, runnerId },
  to: { ...to, runnerId },
});

/** The native session of an identity, as a handoff names it. The handoff names the runner once. */
export const handoffNativeSessionOf = ({
  externalSessionId,
  runtimeKind,
  workingDirectory,
}: AgentSessionIdentityLike): HandoffNativeSession => ({
  externalSessionId,
  runtimeKind,
  workingDirectory,
});

/** The key of a conversation. It stays the same across runtime handoffs. */
export function agentChatKey(parent: AgentChatRef) {
  return JSON.stringify(
    parent.kind === "workspace_session"
      ? [parent.workspaceId, parent.sessionId]
      : [
          parent.workspaceId,
          parent.taskId,
          parent.role,
          parent.first.runtimeKind,
          parent.first.externalSessionId,
          normalizeWorkingDirectory(parent.first.workingDirectory),
        ],
  );
}
