import { z } from "zod";

/**
 * One saved root session of a workspace. It uses the query keys of the Sessions page address, so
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

const SESSION_LINK_PREFIX = "openducktor://session?";
const SESSIONS_PATH = "/sessions";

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

const addressFromSearch = (search: string): SessionAddress | null => {
  const params = new URLSearchParams(search);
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

/**
 * Reads a session link: `openducktor://session?…`, the browser address of the web runner
 * (`http(s)://<host>/sessions?…`), or the address of a hash-routed client (`…#/sessions?…`).
 * Other query keys, such as `draft`, do not matter. A malformed link gives null.
 */
export const parseSessionLink = (value: string): SessionAddress | null => {
  const link = value.trim();
  if (link.startsWith(SESSION_LINK_PREFIX)) {
    return addressFromSearch(link.slice(SESSION_LINK_PREFIX.length));
  }
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "file:") {
    return null;
  }
  const hashRoute = url.hash.startsWith(`#${SESSIONS_PATH}?`) ? url.hash.slice(1) : null;
  if (hashRoute !== null) {
    return addressFromSearch(hashRoute.slice(SESSIONS_PATH.length));
  }
  if (url.pathname !== SESSIONS_PATH || url.protocol === "file:") return null;
  return addressFromSearch(url.search);
};

/** One session link in a text. `start` and `end` cover the whole Markdown link or URL. */
export type SessionLinkMatch = {
  start: number;
  end: number;
  href: string;
  /** The label of a Markdown link. */
  label: string | null;
  address: SessionAddress;
};

export type TextRange = { start: number; end: number };

const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})/;

/** The ranges of fenced code blocks and code spans, where links and references stay text. */
export const findCodeRanges = (text: string): TextRange[] => {
  const ranges: TextRange[] = [];
  let lineStart = 0;
  let fence: { marker: string; start: number } | null = null;
  const proseRanges: TextRange[] = [];
  let proseStart = 0;
  while (lineStart <= text.length) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline < 0 ? text.length : newline;
    const line = text.slice(lineStart, lineEnd);
    const match = FENCE_OPEN.exec(line);
    if (fence === null && match) {
      fence = { marker: match[2] ?? "```", start: lineStart };
      proseRanges.push({ start: proseStart, end: lineStart });
    } else if (fence !== null && match && (match[2] ?? "").startsWith(fence.marker)) {
      const rest = line.slice((match[0] ?? "").length);
      if (rest.trim().length === 0) {
        ranges.push({ start: fence.start, end: lineEnd });
        fence = null;
        proseStart = lineEnd;
      }
    }
    if (newline < 0) break;
    lineStart = newline + 1;
  }
  if (fence !== null) {
    ranges.push({ start: fence.start, end: text.length });
  } else {
    proseRanges.push({ start: proseStart, end: text.length });
  }
  for (const prose of proseRanges) {
    let index = prose.start;
    while (index < prose.end) {
      const open = text.indexOf("`", index);
      if (open < 0 || open >= prose.end) break;
      let runEnd = open;
      while (runEnd < prose.end && text[runEnd] === "`") runEnd += 1;
      const run = text.slice(open, runEnd);
      let close = text.indexOf(run, runEnd);
      while (close >= 0 && close < prose.end && text[close + run.length] === "`") {
        let skip = close;
        while (text[skip] === "`") skip += 1;
        close = text.indexOf(run, skip);
      }
      if (close < 0 || close >= prose.end) {
        index = runEnd;
        continue;
      }
      ranges.push({ start: open, end: close + run.length });
      index = close + run.length;
    }
  }
  return ranges.toSorted((left, right) => left.start - right.start);
};

/** A session link: the app link, or a browser address of the Sessions page. */
const sessionHref = (stop: string): string =>
  `(?:openducktor:\\/\\/session\\?[^${stop}]+|(?:https?|file):\\/\\/[^${stop}]*?\\/sessions\\?[^${stop}]*)`;
const LINK_PATTERN = new RegExp(
  `\\[([^\\]\\n]*)\\]\\(<?(${sessionHref("\\s<>()")})>?\\)|<(${sessionHref("\\s<>")})>|(${sessionHref("\\s<>()[\\]`\"'")})`,
  "g",
);
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

/** False when a text cannot hold a session link, so a caller can skip the full scan. */
export const mayHoldSessionLink = (text: string): boolean =>
  text.includes("openducktor://session?") || text.includes("/sessions?");

/**
 * Finds the session links in a text: Markdown links, autolinks, and bare URLs. Links in code
 * spans and fenced code stay text, as do other URLs.
 */
export const findSessionLinks = (text: string): SessionLinkMatch[] => {
  if (!mayHoldSessionLink(text)) return [];
  const codeRanges = findCodeRanges(text);
  // Matches come in text order, so one index walks the sorted code ranges.
  let codeIndex = 0;
  const insideCode = (start: number, end: number): boolean => {
    while ((codeRanges[codeIndex]?.end ?? Number.POSITIVE_INFINITY) <= start) codeIndex += 1;
    const range = codeRanges[codeIndex];
    return range !== undefined && range.start < end;
  };
  const matches: SessionLinkMatch[] = [];
  for (const match of text.matchAll(LINK_PATTERN)) {
    const start = match.index;
    let end = start + match[0].length;
    let href = match[2] ?? match[3] ?? match[4] ?? "";
    const label = match[2] !== undefined ? (match[1] ?? "") : null;
    if (match[4] !== undefined) {
      const trimmed = href.replace(TRAILING_PUNCTUATION, "");
      end -= href.length - trimmed.length;
      href = trimmed;
    }
    if (insideCode(start, end)) continue;
    const address = parseSessionLink(href);
    if (address === null) continue;
    matches.push({ start, end, href, label, address });
  }
  return matches;
};

/**
 * The label of a session link from its visible text: null when the text is empty or only repeats
 * the link, so the chip shows the title of the session.
 */
export const sessionLinkLabel = (text: string, href: string): string | null => {
  const label = text.trim();
  return label.length === 0 || label === href ? null : label;
};
