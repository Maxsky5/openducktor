/**
 * A text without its whitespace, and the place of each kept character in the full text. Citation
 * matching ignores whitespace, so block breaks that differ between renderers do not matter. This
 * module has no imports, so an isolated page of the mobile app can bundle it.
 */
export type CompactText = { text: string; offsets: number[] };

export const compactText = (text: string): CompactText => {
  let compacted = "";
  const offsets: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (/\s/.test(char)) continue;
    compacted += char;
    offsets.push(index);
  }
  return { text: compacted, offsets };
};
