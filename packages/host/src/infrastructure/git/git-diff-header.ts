import { unquoteGitPath } from "./git-quoted-path";

/**
 * The parser reads `a/` and `b/` paths, and `git apply` removes one path part. A `diff.noprefix` or
 * `diff.mnemonicPrefix` setting changes the prefixes, so every patch read sets them.
 */
export const DIFF_PREFIX_OPTIONS = ["--src-prefix=a/", "--dst-prefix=b/"];

export type DiffGitHeaderToken = {
  remaining: string;
  token: string;
};

export const parseDiffGitHeaderToken = (input: string): DiffGitHeaderToken | undefined => {
  const trimmed = input.trimStart();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.startsWith('"')) {
    let escaped = false;
    for (let index = 1; index < trimmed.length; index += 1) {
      const character = trimmed[index];
      if (character === '"' && !escaped) {
        return {
          token: unquoteGitPath(trimmed.slice(1, index)),
          remaining: trimmed.slice(index + 1),
        };
      }
      escaped = character === "\\" && !escaped;
      if (character !== "\\") {
        escaped = false;
      }
    }
    return undefined;
  }
  const tokenEnd = trimmed.indexOf(" ");
  if (tokenEnd < 0) {
    return { token: trimmed, remaining: "" };
  }
  return { token: trimmed.slice(0, tokenEnd), remaining: trimmed.slice(tokenEnd) };
};
/**
 * The new path of a `diff --git a/<old> b/<new>` line. Git quotes a path with special characters.
 * A bare path can hold spaces, so a bare line without a rename is split where both halves match.
 */
export const parseDiffGitNewPath = (line: string): string | undefined => {
  const rest = line.slice("diff --git ".length);
  if (rest.startsWith('"')) {
    const oldPath = parseDiffGitHeaderToken(rest);
    const newPath = oldPath ? parseDiffGitHeaderToken(oldPath.remaining) : undefined;
    return newPath?.token.startsWith("b/") ? newPath.token.slice(2) : undefined;
  }
  const pathLength = (rest.length - "a/ b/".length) / 2;
  const newPath = rest.slice(rest.length - pathLength);
  return rest.startsWith("a/") &&
    rest.slice(2 + pathLength, 5 + pathLength) === " b/" &&
    rest.slice(2, 2 + pathLength) === newPath
    ? newPath
    : undefined;
};
