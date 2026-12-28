/**
 * Matches the first line of an error or output from a tool call that stopped, or that never ran
 * because the user or a policy declined it. Claude gives its own sentence for a declined call.
 */
export const TOOL_CANCELLED_PATTERN =
  /\b(cancel(?:ed|led)|aborted|stopped|interrupted|terminated|declined)\b|doesn't want to take this action/i;

/** True when the first line of `text` indicates a cancelled or declined tool call. */
export const isCancelledToolErrorText = (text: string): boolean => {
  const firstLine = text.trimStart().split("\n", 1)[0] ?? "";
  return TOOL_CANCELLED_PATTERN.test(firstLine);
};

/**
 * Some runtimes give all the output of a failed command as its error, so its first line can be
 * normal output, such as a warning or a progress line. The preview is the first line that names a
 * failure and the place in a file where it is, as compilers print it. Else it is the first line
 * that names a failure or a place, as linters print the place of each finding first. Else it is
 * the first line with text. Code frame lines quote the source, and summary lines only count the
 * failures, so the preview skips them. It reads only the start of a long output.
 */
const FAILURE_WORD =
  /\b(?:error|errors|fail|failed|failure|fatal|exception|panic|denied|not found|no such file)\b/i;
// A place in a file, such as `src/a.ts:12:3` or `src/a.ts(12,3)`.
const FILE_PLACE = /\S(?::\d+:\d+|\(\d+,\d+\))/;
// A line of a code frame, such as `  45 │ code`, `> 12 | code`, or a diff line `45 45 │ code`. It
// tests a line without its leading spaces, so a long run of spaces cannot slow it down.
const CODE_FRAME_LINE = /^>?\s*\d+(?:\s+\d+)?\s*[│|]/;
// A count of the failures that the lines before name, such as `Found 2 errors in 1 file.`
const SUMMARY_LINE = /^\s*found \d+ (?:errors?|warnings?)\b/i;
// The characters of the rule that some linters draw after the place of a diagnostic.
const RULE_CHARACTERS = new Set(["━", "─"]);
const ERROR_PREVIEW_SCAN_LENGTH = 65_536;

/** A line without the rule at its end, if it has one of three characters or more. */
const withoutTrailingRule = (line: string): string => {
  const trimmed = line.trimEnd();
  let ruleStart = trimmed.length;
  while (ruleStart > 0 && RULE_CHARACTERS.has(trimmed.charAt(ruleStart - 1))) ruleStart -= 1;
  return trimmed.length - ruleStart >= 3 ? trimmed.slice(0, ruleStart).trimEnd() : line;
};

/** The first line with text. */
const firstNonEmptyLine = (text: string): string => {
  let start = 0;
  while (start < text.length) {
    const end = text.indexOf("\n", start);
    const line = text.slice(start, end < 0 ? text.length : end);
    if (line.trim().length > 0) return line;
    if (end < 0) break;
    start = end + 1;
  }
  return text;
};

/** The line of a failed output that says why it failed, and its place among the lines. */
export type FailureLine = { text: string; index: number };

/** The line of a failed output that says why it failed, or null when no line names a failure. */
export const findFailureLine = (text: string): FailureLine | null => {
  const lines = text.slice(0, ERROR_PREVIEW_SCAN_LENGTH).split("\n");
  let firstFinding: FailureLine | null = null;
  for (const [index, rawLine] of lines.entries()) {
    const line = withoutTrailingRule(rawLine);
    if (
      line.trim().length === 0 ||
      CODE_FRAME_LINE.test(line.trimStart()) ||
      SUMMARY_LINE.test(line)
    ) {
      continue;
    }
    const namesFailure = FAILURE_WORD.test(line);
    const hasPlace = FILE_PLACE.test(line);
    if (namesFailure && hasPlace) return { text: line, index };
    if (namesFailure || hasPlace) firstFinding ??= { text: line, index };
  }
  return firstFinding;
};

/** The best single line summarizing why a tool failed. */
export const extractToolErrorPreviewLine = (text: string): string =>
  findFailureLine(text)?.text ?? firstNonEmptyLine(text.slice(0, ERROR_PREVIEW_SCAN_LENGTH));

/** Collapses whitespace and trims a single-line preview to `maxLength` characters. */
export const compactSingleLineText = (value: string, maxLength = 180): string => {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, maxLength)}...`;
};

/**
 * The tools whose output a tool summary ignores. The host drops this output from a compact history,
 * so the host and the clients read the same list.
 */
export const OUTPUT_IGNORED_TOOL_NAMES: ReadonlySet<string> = new Set([
  "read",
  "glob",
  "grep",
  "find",
  "search",
  "list",
  "ls",
  "distill",
]);
