const MIN_SECTIONED_CODE_LENGTH = 24_000;
const LINES_PER_SECTION = 64;

type CodeSection = { start: number; text: string };

/** Split large code between lines so the text views before the live tail can keep their layout. */
export function streamedCodeSections(code: string): CodeSection[] | null {
  if (code.length < MIN_SECTIONED_CODE_LENGTH) return null;

  const sections: CodeSection[] = [];
  let start = 0;
  let lines = 0;
  let lineFeed = code.indexOf("\n");
  let carriageReturn = code.indexOf("\r");
  while (lineFeed !== -1 || carriageReturn !== -1) {
    const endsAtCarriageReturn =
      carriageReturn !== -1 && (lineFeed === -1 || carriageReturn < lineFeed);
    const lineEnd = endsAtCarriageReturn ? carriageReturn : lineFeed;
    const isCrLf = endsAtCarriageReturn && lineFeed === lineEnd + 1;
    const nextStart = lineEnd + (isCrLf ? 2 : 1);
    lines += 1;
    if (lines === LINES_PER_SECTION) {
      sections.push({ start, text: code.slice(start, lineEnd) });
      start = nextStart;
      lines = 0;
    }
    if (endsAtCarriageReturn) carriageReturn = code.indexOf("\r", nextStart);
    if (!endsAtCarriageReturn || isCrLf) lineFeed = code.indexOf("\n", nextStart);
  }
  if (sections.length === 0) return null;
  sections.push({ start, text: code.slice(start) });
  return sections;
}
