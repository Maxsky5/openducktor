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
  const profiles = useHostRuntimeProfiles();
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
