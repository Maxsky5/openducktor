import { resolveSessionProfileBadge } from "../lib/runtime-profile-labels";
import { useHostRuntimeProfiles } from "./session-contexts";
import type { SessionDirectoryEntry } from "@openducktor/contracts";
import type { AgentChatComposerSegment } from "../drafts/agent-chat-composer-draft";
import { formatElapsedAgo } from "../lib/relative-time";
import type { SessionDirectoryLookup } from "../queries/session-directory";

export const SESSION_NOT_AVAILABLE_LABEL = "Session not available";
/** The label of a session chip whose message holds no title, while its current title loads. */
export const SESSION_PLACEHOLDER_LABEL = "Session";

/** The kind of a session as the `@` menu names it. */
export const sessionDirectoryKindLabel = (
  entry: Pick<SessionDirectoryEntry, "kind" | "sideChat">,
): string =>
  entry.sideChat
    ? `Side chat of ${entry.sideChat.parentTitle}`
    : entry.kind === "task"
      ? "Task session"
      : "Chat";

/** The workspace and kind of a session and the time since its last activity, such as `fairnest · Chat · 6m ago`. */
export const sessionDirectoryEntrySubtitle = (
  entry: Pick<SessionDirectoryEntry, "workspaceName" | "kind" | "lastActivityAt" | "sideChat">,
  now: number,
): string => {
  const kind = `${entry.workspaceName} · ${sessionDirectoryKindLabel(entry)}`;
  const lastActivity = Date.parse(entry.lastActivityAt);
  return Number.isNaN(lastActivity) ? kind : `${kind} · ${formatElapsedAgo(now - lastActivity)}`;
};

/** How one session row displays in the `@` autocomplete menu on desktop and mobile. */
export type SessionDirectoryMenuItem = {
  readonly title: string;
  readonly subtitle: string | null;
};

const joinMeta = (parts: readonly (string | null | undefined)[]): string =>
  parts.filter((part): part is string => Boolean(part)).join(" · ");

const activeSessionStatusLabel = (
  status: SessionDirectoryEntry["status"] | undefined,
): string | null => {
  switch (status) {
    case "running":
      return "Running";
    case "waiting_for_input":
      return "Waiting for input";
    case "error":
      return "Error";
    default:
      return null;
  }
};

const stripTrailingRoleSuffix = (displayName: string, roleLabel: string | undefined): string => {
  if (!roleLabel) return displayName;
  const suffix = ` · ${roleLabel}`;
  return displayName.endsWith(suffix) ? displayName.slice(0, -suffix.length) : displayName;
};

/**
 * Formats the title and subtitle of a session row for the `@` menu.
 * - Current-task root sessions show `Spec #1` with live status only when active.
 * - Current-task side chats show their title and `Side chat of Spec #2`.
 * - Current-chat family entries show their title and `Parent chat` or `Side chat`.
 * - Other task sessions show the task title on line 1 and `Spec · workspace` on line 2.
 */
export const sessionDirectoryMenuItem = (
  entry: Pick<
    SessionDirectoryEntry,
    | "displayName"
    | "workspaceName"
    | "kind"
    | "sideChat"
    | "roleLabel"
    | "roleSessionNumber"
    | "inCurrentContext"
  > & { readonly status?: SessionDirectoryEntry["status"] | undefined },
): SessionDirectoryMenuItem => {
  if (entry.inCurrentContext) {
    if (entry.kind === "task") {
      if (entry.sideChat) {
        return {
          title: entry.displayName,
          subtitle: entry.sideChat.parentShortTitle
            ? `Side chat of ${entry.sideChat.parentShortTitle}`
            : "Side chat",
        };
      }
      const title =
        entry.roleLabel && entry.roleSessionNumber !== undefined
          ? `${entry.roleLabel} #${entry.roleSessionNumber}`
          : (entry.roleLabel ?? entry.displayName);
      return { title, subtitle: activeSessionStatusLabel(entry.status) };
    }
    return {
      title: entry.displayName,
      subtitle: entry.sideChat ? "Side chat" : "Parent chat",
    };
  }

  if (entry.sideChat) {
    return {
      title: entry.displayName,
      subtitle: joinMeta([`Side chat of ${entry.sideChat.parentTitle}`, entry.workspaceName]),
    };
  }
  if (entry.kind === "task") {
    const title = stripTrailingRoleSuffix(entry.displayName, entry.roleLabel);
    const meta =
      title === entry.displayName
        ? entry.workspaceName
        : joinMeta([entry.roleLabel, entry.workspaceName]);
    return {
      title,
      subtitle: meta || null,
    };
  }
  return {
    title: entry.displayName,
    subtitle: joinMeta(["Chat", entry.workspaceName]),
  };
};

/** Relative activity timestamp for the right side of a session row, such as `8d ago`. */
export const sessionDirectoryMenuActivity = (
  entry: Pick<SessionDirectoryEntry, "lastActivityAt">,
  now: number,
): string | null => {
  const parsed = Date.parse(entry.lastActivityAt);
  return Number.isNaN(parsed) ? null : formatElapsedAgo(now - parsed);
};

/** How a session chip shows from the read of its directory entry. */
export type SessionChipState = {
  label: string;
  status: "loading" | "available" | "unavailable";
  /** Why the read failed, for a chip that is not available because of an error. */
  error: string | null;
  entry: SessionDirectoryEntry | null;
};

/**
 * How a session chip shows: the current title of an available session, the title that the message
 * or the draft holds while it loads, else "Session not available", also after a failed read.
 */
export const sessionChipOfLookup = (
  lookup: SessionDirectoryLookup,
  title: string | null,
): SessionChipState => {
  switch (lookup.status) {
    case "available":
      return {
        label: lookup.entry.displayName,
        status: "available",
        error: null,
        entry: lookup.entry,
      };
    case "loading":
      return {
        label: title ?? SESSION_PLACEHOLDER_LABEL,
        status: "loading",
        error: null,
        entry: null,
      };
    case "unavailable":
      return {
        label: SESSION_NOT_AVAILABLE_LABEL,
        status: "unavailable",
        error: null,
        entry: null,
      };
    case "error":
      return {
        label: SESSION_NOT_AVAILABLE_LABEL,
        status: "unavailable",
        error: lookup.error,
        entry: null,
      };
  }
};

/** How a session chip of a draft shows: its current title, or that it is not available. */
export type SessionChipRuntime = { kind: SessionDirectoryEntry["runtimeKind"]; label: string };
export type SessionChipDisplay = {
  label: string;
  unavailable: boolean;
  runtime?: SessionChipRuntime | undefined;
};

export const sessionChipRuntime = (
  entry: SessionDirectoryEntry,
  profiles: ReturnType<typeof useHostRuntimeProfiles>,
): SessionChipRuntime => ({
  kind: entry.runtimeKind,
  label: resolveSessionProfileBadge({
    runtimeKind: entry.runtimeKind,
    runtimeProfileId: entry.runtimeProfileId,
    profiles,
  }).ariaLabel,
});

export const useSessionChipRuntime = (entry: SessionDirectoryEntry | null) => {
  const profiles = useHostRuntimeProfiles(entry?.runnerId);
  return entry?.sideChat ? sessionChipRuntime(entry, profiles) : undefined;
};

/** The displays of the session chips of a draft, by segment ID. */
export type SessionChipDisplays = Readonly<Record<string, SessionChipDisplay>>;

type SessionMentionSegment = Extract<AgentChatComposerSegment, { kind: "session_mention" }>;

/** How a chip shows: the display of its loaded entry, else the title that the draft holds. */
export const sessionChipDisplayOf = (
  segment: SessionMentionSegment,
  displays: SessionChipDisplays,
): SessionChipDisplay => displays[segment.id] ?? { label: segment.label, unavailable: false };
