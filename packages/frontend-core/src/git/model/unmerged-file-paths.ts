import type { FileStatus } from "@openducktor/contracts";

export const collectUnmergedFilePaths = (fileStatuses: readonly FileStatus[]): string[] =>
  fileStatuses.filter(({ status }) => status === "unmerged").map(({ path }) => path);
