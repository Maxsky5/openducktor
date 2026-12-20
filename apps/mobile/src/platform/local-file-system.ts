import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { Directory, File, Paths } from "expo-file-system";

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
  /**
   * Writes the body of a GET of `url` into the file `uri` and resolves with the HTTP status. The
   * file exists only after a 2xx status. It rejects when no answer comes. It sends no `Origin`
   * header, so the host treats it as a native client.
   */
  download(url: string, uri: string): Promise<number>;
};

// Expo rejects a status outside 2xx with this text in its message, and gives no status field.
const EXPO_DOWNLOAD_STATUS = /response has status:? (\d{3})\b/;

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
  async download(url, uri) {
    try {
      await File.downloadFileAsync(url, new File(uri), { idempotent: true });
    } catch (cause) {
      const status = EXPO_DOWNLOAD_STATUS.exec(errorMessage(cause))?.[1];
      if (status === undefined) throw cause;
      return Number(status);
    }
    // Expo resolves only for a 2xx status, and it does not give the exact status.
    return 200;
  },
};
