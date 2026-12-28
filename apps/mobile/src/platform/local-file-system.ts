import { Directory, File, Paths } from "expo-file-system";

export type LocalFileSystem = {
  draftUri(digest: string): string;
  saveDraft(digest: string, fromUri: string | null, base64: string | null): Promise<void>;
  removeDraft(digest: string): Promise<void>;
  cacheUri(parts: readonly string[]): string;
  createDirectory(uri: string): void;
  createFile(uri: string): void;
  removeFile(uri: string): void;
  removeDirectory(uri: string): void;
  size(uri: string): number;
  readBytes(uri: string): Promise<Uint8Array>;
  readText(uri: string): Promise<string>;
  readBase64(uri: string): Promise<string>;
  writeBytes(uri: string, bytes: Uint8Array): Promise<void>;
  writeBase64(uri: string, base64: string, append: boolean): Promise<void>;
  /** Adds bytes at the end of an existing file. */
  appendBytes(uri: string, bytes: Uint8Array): Promise<void>;
};

const draftDirectory = () => new Directory(Paths.document, "draft-attachments");
const draftFile = (digest: string) => new File(draftDirectory(), digest);

export const localFiles: LocalFileSystem = {
  draftUri: (digest) => draftFile(digest).uri,
  async saveDraft(digest, fromUri, base64) {
    draftDirectory().create({ intermediates: true, idempotent: true });
    const destination = draftFile(digest);
    if (fromUri) await new File(fromUri).copy(destination);
    else if (base64 !== null) await destination.write(base64, { encoding: "base64" });
    else throw new Error("Add the missing file again.");
  },
  async removeDraft(digest) {
    const file = draftFile(digest);
    if (file.exists) file.delete();
  },
  cacheUri: (parts) => Paths.join(Paths.cache, ...parts),
  createDirectory: (uri) => new Directory(uri).create({ intermediates: true, idempotent: true }),
  createFile: (uri) => new File(uri).create(),
  removeFile(uri) {
    const file = new File(uri);
    if (file.exists) file.delete();
  },
  removeDirectory(uri) {
    const directory = new Directory(uri);
    if (directory.exists) directory.delete();
  },
  size: (uri) => new File(uri).size,
  readBytes: (uri) => new File(uri).bytes(),
  readText: (uri) => new File(uri).text(),
  readBase64: (uri) => new File(uri).base64(),
  writeBytes: async (uri, bytes) => new File(uri).write(bytes),
  writeBase64: async (uri, base64, append) =>
    new File(uri).write(base64, { encoding: "base64", append }),
  appendBytes: async (uri, bytes) => new File(uri).write(bytes, { append: true }),
};
