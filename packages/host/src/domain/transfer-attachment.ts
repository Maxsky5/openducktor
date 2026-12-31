export const transferBasename = (path: string) => path.split(/[\\/]/).at(-1)!;

export const transferAttachmentKey = (id: string, basename: string) =>
  JSON.stringify([id, basename]);

export const transferredAttachmentPath = (
  paths: ReadonlyMap<string, string>,
  submissionId: string,
  path: string,
) => paths.get(transferAttachmentKey(submissionId, transferBasename(path)));
