import { randomUUID } from "node:crypto";
import { chmod, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Writes a temporary file beside the target, then renames it, so a reader never sees half a file.
 * The temporary file is private until it has its full content, and a failure removes it.
 */
export const writeFileAtomically = async (
  target: string,
  text: string,
  mode = 0o600,
): Promise<void> => {
  const temporary = path.join(path.dirname(target), `.${randomUUID()}.odt-tmp`);
  try {
    await writeFile(temporary, text, { flag: "wx", mode: 0o600 });
    await chmod(temporary, mode);
    await rename(temporary, target);
  } catch (cause) {
    await rm(temporary, { force: true });
    throw cause;
  }
};
