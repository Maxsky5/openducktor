const uuidPrefixPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i;
export const readStagedAttachmentOriginalName = (fileName: string): string =>
  fileName.replace(uuidPrefixPattern, "");
