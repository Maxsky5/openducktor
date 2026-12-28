import * as nodeFiles from "node:fs/promises";
import { createRequire } from "node:module";

/**
 * The file functions for files of the user. Electron changes `node:fs`, so that an `.asar` file looks
 * like a folder: a copy of it fails, and so does the removal of its folder. The Electron module
 * `original-fs` has the functions without this change.
 */
export const plainFiles: typeof nodeFiles = process.versions.electron
  ? createRequire(import.meta.url)("original-fs").promises
  : nodeFiles;
