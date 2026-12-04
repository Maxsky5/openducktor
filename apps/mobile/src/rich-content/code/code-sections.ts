const MIN_SECTIONED_CODE_LENGTH = 24_000;
const LINES_PER_SECTION = 64;

type CodeSection = { start: number; text: string };

/** Split large code between lines so the text views before the live tail can keep their layout. */
export function streamedCodeSections(code: string): CodeSection[] | null {
  if (code.length < MIN_SECTIONED_CODE_LENGTH) return null;

  const sections: CodeSection[] = [];
  let start = 0;
  let lines = 0;
  for (const ending of code.matchAll(/\r\n|[\r\n]/g)) {
    lines += 1;
    if (lines < LINES_PER_SECTION) continue;
    sections.push({ start, text: code.slice(start, ending.index) });
    start = ending.index + ending[0].length;
    lines = 0;
  }
  if (sections.length === 0) return null;
  sections.push({ start, text: code.slice(start) });
  return sections;
}
