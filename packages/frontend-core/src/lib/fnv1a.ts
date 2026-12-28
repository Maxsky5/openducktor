/** A 32-bit FNV-1a hash as hexadecimal text, for keys and not for security. */
export const fnv1a32 = (input: string, seed = 0x811c9dc5): string => {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
};
