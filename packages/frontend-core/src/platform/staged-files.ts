import type { AttachmentStager, DeviceFileReference } from "./device-file";

/** An uploaded copy as a message reports it. Some runtimes give its content as the path. */
type ReportedCopy = { readonly path?: string; readonly stagedPath?: string | undefined };

/** Copies device files to a runner, and knows which file of this device each copy came from. */
export type StagedFiles = {
  readonly stage: AttachmentStager;
  /**
   * The file of this device behind a reported copy, or null when another device sent it. Its
   * preview needs no download, so a sent picture stays when the host reports its message.
   */
  readonly localFile: (runnerId: string, copy: ReportedCopy) => DeviceFileReference | null;
};

export const createStagedFiles = (copyToRunner: AttachmentStager): StagedFiles => {
  const files = new Map<string, DeviceFileReference>();
  const keyOf = (runnerId: string, path: string): string => JSON.stringify([runnerId, path]);
  return {
    stage: async (file, runnerId, browserUpload) => {
      if (browserUpload) return copyToRunner(file, runnerId, browserUpload);
      const path = await copyToRunner(file, runnerId);
      files.set(keyOf(runnerId, path), file);
      return path;
    },
    localFile: (runnerId, { path, stagedPath = path }) =>
      stagedPath ? (files.get(keyOf(runnerId, stagedPath)) ?? null) : null,
  };
};
