import { z } from "zod";
import { voidOperationResultSchema, type RunnerLinkOperationSchema } from "./runner-operation-base";

/** One path segment, so a folder is always a direct child of the session folder root. */
export const sessionFolderNameSchema = z.string().regex(/^(?!\.{1,2}$)[a-zA-Z0-9._-]+$/);

const folderInput = z.strictObject({ workingDirectory: z.string().min(1) });
const folderPath = z.strictObject({ workingDirectory: z.string().min(1) });

/**
 * The folders of the No project sessions in the data folder of a runner. The server supplies the
 * name of a new folder, and the runner owns its path. `create` and `recreate` refuse a
 * data folder that is in a Git repository.
 */
export const SESSION_FOLDER_OPERATIONS = {
  /** Creates an empty folder. It fails when a folder with this name exists. */
  "sessionFolders.create": {
    input: z.strictObject({ folderName: sessionFolderNameSchema }),
    result: folderPath,
  },
  /** Keeps an existing folder with its files, or creates an empty folder at the same path. */
  "sessionFolders.recreate": { input: folderInput, result: folderPath },
  /** Finds the directories that are in the session folders. A repository must not use them. */
  "sessionFolders.findInside": {
    input: z.strictObject({ directories: z.array(z.string().min(1)) }),
    result: z.strictObject({ inside: z.array(z.string()) }),
    access: "read",
  },
  /** Removes the folder only when it is empty or missing. */
  "sessionFolders.discardEmpty": {
    input: folderInput,
    result: z.strictObject({ removed: z.boolean() }),
  },
  /** Removes the folder and its files. A missing folder is not an error. */
  "sessionFolders.remove": { input: folderInput, result: voidOperationResultSchema },
} satisfies Record<string, RunnerLinkOperationSchema>;
