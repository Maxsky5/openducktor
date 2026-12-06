import { z } from "zod";

/** A pull request that a user put in a message: its number, title, and URL at selection time. */
export const pullRequestReferenceSchema = z.strictObject({
  number: z.number().int().positive(),
  title: z.string().min(1),
  url: z.url({ protocol: /^https?$/ }),
});
export type PullRequestReference = z.infer<typeof pullRequestReferenceSchema>;

export type PullRequestReferenceMatch = {
  start: number;
  end: number;
  reference: PullRequestReference;
};

const escapeLabel = (title: string): string =>
  title.replace(/\r\n|[\r\n]/gu, " ").replace(/[\\[\]]/gu, (character) => `\\${character}`);

// `encodeURIComponent` keeps parentheses, which would end the Markdown link.
const escapeUrlCharacter = (character: string): string => {
  switch (character) {
    case "(":
      return "%28";
    case ")":
      return "%29";
    default:
      return encodeURIComponent(character);
  }
};

const encodeUrl = (url: string): string => url.replace(/[\s()]/gu, escapeUrlCharacter);

/**
 * The text that the agent gets for a pull request chip, such as
 * `[PR #42: Fix login](https://github.com/acme/app/pull/42)`. Runtime histories keep this text,
 * so a change of the format must still read this format.
 */
export const formatPullRequestReferenceText = (reference: PullRequestReference): string =>
  `[PR #${reference.number}: ${escapeLabel(reference.title)}](${encodeUrl(reference.url)})`;

const PULL_REQUEST_REFERENCE_PATTERN =
  /\[PR #([1-9]\d*): ((?:[^\\[\]\r\n]|\\[\\[\]])+)\]\((https?:\/\/[^\s()]+)\)/gu;

/** Each pull request reference that `formatPullRequestReferenceText` wrote in a text. */
export const findPullRequestReferences = (text: string): PullRequestReferenceMatch[] => {
  if (!text.includes("[PR #")) return [];
  const matches: PullRequestReferenceMatch[] = [];
  for (const match of text.matchAll(PULL_REQUEST_REFERENCE_PATTERN)) {
    const parsed = pullRequestReferenceSchema.safeParse({
      number: Number(match[1]),
      title: match[2]?.replace(/\\([\\[\]])/gu, "$1"),
      url: match[3],
    });
    if (!parsed.success || !Number.isSafeInteger(parsed.data.number)) continue;
    matches.push({
      start: match.index,
      end: match.index + match[0].length,
      reference: parsed.data,
    });
  }
  return matches;
};

/** A piece of a text: plain text, or a pull request reference. `start` is its offset in the text. */
export type PullRequestTextPiece =
  | { kind: "text"; start: number; text: string }
  | { kind: "pull_request"; start: number; reference: PullRequestReference };

/** The text split at each pull request reference, in order. It leaves out empty texts. */
export const splitPullRequestReferences = (text: string): PullRequestTextPiece[] => {
  const pieces: PullRequestTextPiece[] = [];
  let cursor = 0;
  for (const { start, end, reference } of findPullRequestReferences(text)) {
    if (start > cursor)
      pieces.push({ kind: "text", start: cursor, text: text.slice(cursor, start) });
    pieces.push({ kind: "pull_request", start, reference });
    cursor = end;
  }
  if (cursor < text.length) pieces.push({ kind: "text", start: cursor, text: text.slice(cursor) });
  return pieces;
};

/** The text with each pull request reference shortened to its chip text, such as `#42`. */
export const shortenPullRequestReferences = (text: string): string =>
  splitPullRequestReferences(text)
    .map((piece) => (piece.kind === "text" ? piece.text : `#${piece.reference.number}`))
    .join("");
