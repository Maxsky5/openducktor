import type {
  AgentUserMessageDisplayPart,
  AgentUserMessagePart,
} from "../types/agent-orchestrator";

type AgentTextPart = Extract<AgentUserMessagePart, { kind: "text" }>;
type CodeRange = { start: number; end: number };

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;

const collectInlineCodeRanges = (
  text: string,
  start: number,
  end: number,
  ranges: CodeRange[],
): void => {
  let index = start;
  while (index < end) {
    const open = text.indexOf("`", index);
    if (open < 0 || open >= end) break;
    let runEnd = open + 1;
    while (runEnd < end && text[runEnd] === "`") runEnd += 1;
    const run = text.slice(open, runEnd);
    let close = text.indexOf(run, runEnd);
    while (close >= 0 && close + run.length <= end && text[close + run.length] === "`") {
      let skip = close + run.length;
      while (skip < end && text[skip] === "`") skip += 1;
      close = text.indexOf(run, skip);
    }
    if (close < 0 || close + run.length > end) {
      index = runEnd;
      continue;
    }
    ranges.push({ start: open, end: close + run.length });
    index = close + run.length;
  }
};

/** The ranges of fenced code blocks and inline code spans, where tokens stay plain text. */
const findCodeRanges = (text: string): CodeRange[] => {
  const ranges: CodeRange[] = [];
  let fence: { marker: string; start: number } | null = null;
  let lineStart = 0;
  let proseStart = 0;
  while (lineStart <= text.length) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline < 0 ? text.length : newline;
    const line = text.slice(lineStart, lineEnd);
    const match = FENCE_OPEN.exec(line);
    const marker = match?.[1];
    if (match !== null && marker !== undefined) {
      if (fence === null) {
        collectInlineCodeRanges(text, proseStart, lineStart, ranges);
        fence = { marker, start: lineStart };
      } else if (
        marker.startsWith(fence.marker) &&
        line.slice(match[0].length).trim().length === 0
      ) {
        ranges.push({ start: fence.start, end: lineEnd });
        fence = null;
        proseStart = lineEnd;
      }
    }
    if (newline < 0) break;
    lineStart = newline + 1;
  }
  if (fence !== null) ranges.push({ start: fence.start, end: text.length });
  else collectInlineCodeRanges(text, proseStart, text.length, ranges);
  return ranges;
};

/**
 * A reference that message text names: `/command` at the start, `$skill`, and `@path` or
 * `@"path with spaces"`. The Claude adapter writes the quoted form.
 * `serializeAgentUserMessagePartsToText` writes no quotes.
 */
export type AgentMessageTextToken =
  | { kind: "slash_command"; trigger: string; start: number; end: number }
  | { kind: "skill_mention"; name: string; start: number; end: number }
  | { kind: "file_reference"; path: string; start: number; end: number };

const LEADING_SLASH_COMMAND = /^\s*\/([^\s/]+)(?=\s|$)/u;
const SKILL_TOKEN = /\$([A-Za-z][\w.:-]*)/gu;
const FILE_TOKEN = /@(?:"((?:\\.|[^"\\])*)"|([^\s"]+))/gu;
const TRAILING_PUNCTUATION = /[,.;:!?)}\]]+$/u;
const TOKEN_BOUNDARY = /[\s([{"']/u;
const QUOTED_ESCAPE = /\\(.)/gu;

const startsToken = (text: string, start: number): boolean =>
  start === 0 || TOKEN_BOUNDARY.test(text[start - 1] ?? "");

const skillTokens = (text: string): AgentMessageTextToken[] =>
  [...text.matchAll(SKILL_TOKEN)].flatMap((match): AgentMessageTextToken[] => {
    const name = (match[1] ?? "").replace(TRAILING_PUNCTUATION, "");
    if (!startsToken(text, match.index) || name.length === 0) return [];
    return [
      { kind: "skill_mention", name, start: match.index, end: match.index + 1 + name.length },
    ];
  });

const fileTokens = (text: string): AgentMessageTextToken[] =>
  [...text.matchAll(FILE_TOKEN)].flatMap((match): AgentMessageTextToken[] => {
    if (!startsToken(text, match.index)) return [];
    const quoted = match[1];
    if (quoted !== undefined) {
      const path = quoted.replace(QUOTED_ESCAPE, "$1");
      if (path.length === 0) return [];
      return [
        { kind: "file_reference", path, start: match.index, end: match.index + match[0].length },
      ];
    }
    const path = (match[2] ?? "").replace(TRAILING_PUNCTUATION, "");
    if (path.length === 0) return [];
    return [
      { kind: "file_reference", path, start: match.index, end: match.index + 1 + path.length },
    ];
  });

/**
 * The tokens of message text, in text order. A command counts only at the start of the text, as
 * a runtime reads it. Tokens in code spans and fenced code blocks stay text.
 */
export const findAgentMessageTextTokens = (text: string): AgentMessageTextToken[] => {
  const codeRanges = findCodeRanges(text);
  const inCode = (token: AgentMessageTextToken): boolean =>
    codeRanges.some((range) => token.start < range.end && range.start < token.end);
  const command = LEADING_SLASH_COMMAND.exec(text);
  const commandTokens: AgentMessageTextToken[] = command
    ? [
        {
          kind: "slash_command",
          trigger: command[1] ?? "",
          // The command takes the space before it, so the message starts with the command.
          start: 0,
          end: command[0].length,
        },
      ]
    : [];
  return [...commandTokens, ...skillTokens(text), ...fileTokens(text)]
    .filter((token) => !inCode(token))
    .sort((left, right) => left.start - right.start);
};

/**
 * Message parts from text and the part of each token. A token with no part stays text, so text
 * that only looks like a token, such as an unknown skill, reaches the runtime as it was written.
 */
export const agentMessagePartsFromText = <
  Part extends AgentUserMessagePart | AgentUserMessageDisplayPart,
>(
  text: string,
  tokens: readonly AgentMessageTextToken[],
  partOf: (token: AgentMessageTextToken) => Part | null,
): (Part | AgentTextPart)[] => {
  const parts: (Part | AgentTextPart)[] = [];
  const pushText = (value: string): void => {
    if (value.length === 0) return;
    const last = parts.at(-1);
    if (last?.kind === "text") last.text += value;
    else parts.push({ kind: "text", text: value });
  };
  let cursor = 0;
  for (const token of tokens) {
    if (token.start < cursor) continue;
    const part = partOf(token);
    if (part === null) continue;
    pushText(text.slice(cursor, token.start));
    parts.push(part);
    cursor = token.end;
  }
  pushText(text.slice(cursor));
  return parts;
};
