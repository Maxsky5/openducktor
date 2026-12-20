import { z } from "zod";

/**
 * One saved session of a workspace. It uses the query keys of the Sessions page address, so
 * a session link opens the same page in every client.
 */
export const sessionAddressSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    workspaceId: z.string().min(1),
    kind: z.literal("task"),
    taskId: z.string().min(1),
    role: z.string().min(1),
    externalSessionId: z.string().min(1),
  }),
  z.strictObject({
    workspaceId: z.string().min(1),
    kind: z.literal("workspace"),
    workspaceSessionId: z.string().min(1),
  }),
]);
export type SessionAddress = z.infer<typeof sessionAddressSchema>;

export const SESSION_LINK_PREFIX = "openducktor://session?";

const TASK_SESSION_ID_PREFIX = "task:";
const CHAT_SESSION_ID_PREFIX = "chat:";

const decodeComponent = (value: string): string | null => {
  try {
    const decoded = decodeURIComponent(value);
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
};

export type ParsedSessionId =
  | { kind: "task"; taskId: string; externalSessionId: string }
  | { kind: "workspace"; workspaceSessionId: string };

/**
 * A session ID with its workspace: all that a Session Directory lookup needs. Each address is one,
 * and a session ID that a session tool names becomes one in the workspace of its transcript.
 */
export type SessionKey = ParsedSessionId & { workspaceId: string };

/**
 * The OpenDucktor session ID: the compact form of an address that the session tools take and
 * return. It names no workspace and no role, because the Session Directory of the caller
 * workspace resolves it. Components are percent-encoded, because task IDs are free strings.
 */
export const formatSessionId = (session: ParsedSessionId): string =>
  session.kind === "task"
    ? `${TASK_SESSION_ID_PREFIX}${encodeURIComponent(session.taskId)}:${encodeURIComponent(session.externalSessionId)}`
    : `${CHAT_SESSION_ID_PREFIX}${encodeURIComponent(session.workspaceSessionId)}`;

/** Reads an OpenDucktor session ID, or returns null for another value. */
export const parseSessionId = (value: string): ParsedSessionId | null => {
  const trimmed = value.trim();
  if (trimmed.startsWith(CHAT_SESSION_ID_PREFIX)) {
    const rest = trimmed.slice(CHAT_SESSION_ID_PREFIX.length);
    if (rest.includes(":")) return null;
    const workspaceSessionId = decodeComponent(rest);
    return workspaceSessionId === null ? null : { kind: "workspace", workspaceSessionId };
  }
  if (!trimmed.startsWith(TASK_SESSION_ID_PREFIX)) return null;
  const parts = trimmed.slice(TASK_SESSION_ID_PREFIX.length).split(":");
  if (parts.length !== 2) return null;
  const taskId = decodeComponent(parts[0] ?? "");
  const externalSessionId = decodeComponent(parts[1] ?? "");
  if (taskId === null || externalSessionId === null) return null;
  return { kind: "task", taskId, externalSessionId };
};

/** The search part of the Sessions page address that opens the session. */
const formatSessionSearchParams = (address: SessionAddress): URLSearchParams => {
  const params = new URLSearchParams();
  params.set("workspace", address.workspaceId);
  params.set("kind", address.kind);
  if (address.kind === "task") {
    params.set("task", address.taskId);
    params.set("session", address.externalSessionId);
    params.set("agent", address.role);
  } else {
    params.set("session", address.workspaceSessionId);
  }
  return params;
};

/** The `openducktor://` link of a session. It holds no title, so a rename keeps it valid. */
export const formatSessionLink = (address: SessionAddress): string =>
  `${SESSION_LINK_PREFIX}${formatSessionSearchParams(address).toString()}`;

/**
 * Reads an `openducktor://session?…` link. Extra query keys do not matter. Web addresses and
 * malformed links give null.
 */
export const parseSessionLink = (value: string): SessionAddress | null => {
  const link = value.trim();
  if (!link.startsWith(SESSION_LINK_PREFIX) || /\s/.test(link)) return null;
  const params = new URLSearchParams(link.slice(SESSION_LINK_PREFIX.length));
  const workspaceId = params.get("workspace");
  const session = params.get("session");
  if (!workspaceId || !session) return null;
  const kind = params.get("kind");
  if (kind === "workspace") return { workspaceId, kind, workspaceSessionId: session };
  if (kind !== "task") return null;
  const taskId = params.get("task");
  const role = params.get("agent");
  if (!taskId || !role) return null;
  return { workspaceId, kind, taskId, role, externalSessionId: session };
};

/** False when a text cannot hold a session link, so a caller can skip the full scan. */
export const mayHoldSessionLink = (text: string): boolean => text.includes(SESSION_LINK_PREFIX);

/**
 * The label of a session link from its visible text: null when the text is empty or only repeats
 * the link, so the chip shows the title of the session.
 */
export const sessionLinkLabel = (text: string, href: string): string | null => {
  const label = text.trim();
  return label.length === 0 || label === href ? null : label;
};
