import { Directory, File, FileMode, Paths } from "expo-file-system";

/** An open device file that takes bytes in order. Close it after the last write. */
export type ByteWriter = { write(bytes: Uint8Array): Promise<void>; close(): void };

export type LocalFileSystem = {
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
  /** Opens an existing file to write it from its start. */
  openWriter(uri: string): ByteWriter;
};

export const localFiles: LocalFileSystem = {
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
  openWriter(uri) {
    const handle = new File(uri).open(FileMode.WriteOnly);
    return { write: (bytes) => handle.writeBytes(bytes), close: () => handle.close() };
  },
};
