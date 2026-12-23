import { LEFTOVER_FILE_COUNT_LIMIT } from "@openducktor/contracts";
import { plural } from "./plural";

/** What a removal does with the files of a folder that Git no longer tracks. */
export const leftoverFilesLine = (
  owner: "task" | "session",
  count: number,
  removes: boolean,
): string => {
  const files =
    count < LEFTOVER_FILE_COUNT_LIMIT
      ? plural(count, "file")
      : `${LEFTOVER_FILE_COUNT_LIMIT} or more files`;
  return `Git no longer tracks the ${owner} folder. Its ${files} will be ${removes ? "permanently deleted" : "kept"}.`;
};
