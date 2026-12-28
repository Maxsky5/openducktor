/** The bytes of the named C escapes that Git writes in a quoted path. */
const GIT_PATH_ESCAPES = new Map([
  ["a", 7],
  ["b", 8],
  ["t", 9],
  ["n", 10],
  ["v", 11],
  ["f", 12],
  ["r", 13],
  ['"', 34],
  ["\\", 92],
]);
const GIT_PATH_ESCAPE = /\\(?:([0-7]{3})|([abtnvfr"\\]))/gu;
const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

/**
 * Reads the inside of a path that Git quotes in C style. Git writes each byte of a non-ASCII
 * name as an octal escape, so `\303\251.txt` is `é.txt`.
 */
export const unquoteGitPath = (quoted: string): string => {
  const bytes: number[] = [];
  let textStart = 0;
  for (const escape of quoted.matchAll(GIT_PATH_ESCAPE)) {
    bytes.push(...utf8Encoder.encode(quoted.slice(textStart, escape.index)));
    const [sequence, octal, character] = escape;
    bytes.push(octal ? Number.parseInt(octal, 8) : (GIT_PATH_ESCAPES.get(character ?? "") ?? 0));
    textStart = escape.index + sequence.length;
  }
  bytes.push(...utf8Encoder.encode(quoted.slice(textStart)));
  return utf8Decoder.decode(Uint8Array.from(bytes));
};

/** A path to the end of a header line, such as `rename to <path>`. Git quotes it when needed. */
export const headerLinePath = (value: string): string =>
  value.length > 1 && value.startsWith('"') && value.endsWith('"')
    ? unquoteGitPath(value.slice(1, -1))
    : value;

const NAMED_ESCAPES = new Map([...GIT_PATH_ESCAPES].map(([character, byte]) => [byte, character]));

/**
 * Writes a path as Git does: in C style with quotes when a character needs an escape. `core.quotePath`
 * decides if a non-ASCII byte needs one.
 */
export const quoteGitPath = (value: string, quoteNonAscii: boolean): string => {
  // oxlint-disable-next-line no-control-regex -- Git escapes control characters in a path.
  if (!(quoteNonAscii ? /[^ !#-[\]-~]/u : /[\0-\x1f"\\\x7f]/u).test(value)) return value;
  let quoted = "";
  for (const character of value) {
    for (const byte of utf8Encoder.encode(character)) {
      const named = NAMED_ESCAPES.get(byte);
      if (named) quoted += `\\${named}`;
      else if (byte < 0x20 || byte === 0x7f || (byte >= 0x80 && quoteNonAscii)) {
        quoted += `\\${byte.toString(8).padStart(3, "0")}`;
      } else if (byte < 0x80) quoted += character;
      else {
        quoted += character;
        break;
      }
    }
  }
  return `"${quoted}"`;
};
