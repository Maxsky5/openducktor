import { createHash } from "node:crypto";
import { lstat, mkdir, realpath, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const localKey = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 32);

/** Keep the socket name below the Unix path limit, also for long config root paths on macOS. */
export const localEndpointDirectory = async (root: string) => {
  const key = localKey(await realpath(root));
  if (process.platform === "win32") return join(tmpdir(), "openducktor-" + key);
  const user = process.getuid!();
  const directory = join("/tmp", "odt-" + user + "-" + key);
  await mkdir(directory, { mode: 0o700, recursive: true });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.uid !== user || (info.mode & 0o077) !== 0)
    throw new Error(
      "OpenDucktor needs a private local socket directory. Check its owner and permissions.",
    );
  return directory;
};

export const socketPath = (directory: string, name: string) =>
  process.platform === "win32"
    ? `\\\\.\\pipe\\odt-${localKey(directory)}-${name}`
    : join(directory, name);

export const localSockets = async (directory: string) => {
  if (process.platform !== "win32") return readdir(directory);
  const namespace = "\\\\.\\pipe\\";
  const prefix = socketPath(directory, "").slice(namespace.length);
  return (await readdir(namespace))
    .filter((name) => name.startsWith(prefix))
    .map((name) => name.slice(prefix.length));
};
