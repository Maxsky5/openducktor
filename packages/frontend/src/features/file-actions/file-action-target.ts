import type { FileActionTarget } from "@openducktor/frontend-core/files/file-actions";

export type { FileActionTarget };
export { fileActionTarget, fileReadScope } from "@openducktor/frontend-core/files/file-actions";

/**
 * The file of a file menu. A place that shows a file knows it when the menu opens. A chat link
 * resolves it only when the user picks an action, so the menu opens at once.
 */
export type FileMenuSource =
  | {
      kind: "file";
      target: FileActionTarget;
      /** The diff shows the file as deleted, so it has no content on disk. */
      deleted?: boolean;
    }
  | { kind: "link"; runnerId: string | null; resolve: () => Promise<FileActionTarget> };
