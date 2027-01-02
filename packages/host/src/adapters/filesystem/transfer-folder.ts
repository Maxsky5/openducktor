import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import path from "node:path";
import { Effect } from "effect";
import { extract, pack, type Extract, type Header, type Pack } from "tar-stream";
import { z } from "zod";
import { errorMessage, HostValidationError, toHostValidationError } from "../../effect/host-errors";
import type { TransferFolderPort } from "../../ports/transfer-folder-port";
import { hasErrorCode } from "./filesystem-error-code";
import { plainFiles } from "./plain-files";

type FolderEntry = {
  /** The path in the folder, with `/` between its parts. */
  name: string;
  type: "file" | "directory" | "symlink";
  size: number;
  mode: number;
  mtimeMs: number;
  linkTarget: string | null;
};

const PERMISSIONS = 0o7777;
/** The files and folders get their saved mode last, because a read-only folder refuses files. */
const PRIVATE_FOLDER = 0o700;
const PRIVATE_FILE = 0o600;

const entryProblem = (name: string, problem: string, cause?: unknown) =>
  new HostValidationError({
    field: "sessionFolder",
    message: `Cannot move “${name}” of the session folder: ${problem} Change or remove it, then review the move again.`,
    cause,
  });

const toError = (cause: unknown) => (cause instanceof Error ? cause : new Error(String(cause)));

/** The archive library does not type its chunks. They are always bytes. */
const bytesSchema = z.instanceof(Uint8Array);

const named = async <A>(name: string, work: () => Promise<A>): Promise<A> => {
  try {
    return await work();
  } catch (cause) {
    if (cause instanceof HostValidationError) throw cause;
    throw entryProblem(name, `${errorMessage(cause)}.`, cause);
  }
};

const entryType = (name: string, stats: Stats): FolderEntry["type"] => {
  if (stats.isSymbolicLink()) return "symlink";
  if (stats.isDirectory()) return "directory";
  if (stats.isFile()) return "file";
  throw entryProblem(name, "it is a socket, a pipe, or a device.");
};

/** Waits until a stream takes more data, or until it closed. */
const writable = (stream: ReturnType<Pack["entry"]> | Extract) =>
  new Promise<void>((resolve) => {
    const done = () => {
      stream.off("drain", done);
      stream.off("close", done);
      resolve();
    };
    stream.on("drain", done);
    stream.on("close", done);
  });

/** Each entry of a folder: a folder before its content, and every link after the other entries. */
const listEntries = async (root: string): Promise<FolderEntry[]> => {
  const entries: FolderEntry[] = [];
  const visit = async (parent: string): Promise<void> => {
    const names = await named(parent || ".", () => plainFiles.readdir(path.join(root, parent)));
    for (const base of names.sort()) {
      const name = parent ? `${parent}/${base}` : base;
      const target = path.join(root, name);
      const stats = await named(name, () => plainFiles.lstat(target));
      const type = entryType(name, stats);
      entries.push({
        name,
        type,
        size: type === "file" ? stats.size : 0,
        mode: stats.mode & PERMISSIONS,
        mtimeMs: stats.mtimeMs,
        linkTarget:
          type === "symlink" ? await named(name, () => plainFiles.readlink(target)) : null,
      });
      if (type === "directory") await visit(name);
    }
  };
  await visit("");
  return [
    ...entries.filter((entry) => entry.type !== "symlink"),
    ...entries.filter((entry) => entry.type === "symlink"),
  ];
};

const headerOf = (entry: FolderEntry) => ({
  name: entry.name,
  type: entry.type,
  size: entry.size,
  mode: entry.mode,
  mtime: new Date(entry.mtimeMs),
  // The pax record keeps the part of the time below one second.
  pax: { mtime: String(entry.mtimeMs / 1000) },
  ...(entry.linkTarget !== null && { linkname: entry.linkTarget }),
});

const sendFile = async (
  archive: ReturnType<typeof pack>,
  root: string,
  entry: FolderEntry,
  signal: AbortSignal,
) => {
  const file = await plainFiles.open(path.join(root, entry.name), "r");
  try {
    const sink = archive.entry(headerOf(entry));
    const finished = new Promise<void>((resolve, reject) => {
      sink.on("finish", resolve);
      sink.on("error", reject);
      sink.on("close", () => reject(new Error("The archive closed before the file ended")));
    });
    // The rejection of a closed archive can arrive before the last await reads it.
    finished.catch(() => undefined);
    let sent = 0;
    const buffer = Buffer.allocUnsafe(256 * 1024);
    while (sent < entry.size) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(
        buffer,
        0,
        Math.min(buffer.length, entry.size - sent),
        sent,
      );
      if (bytesRead === 0) throw entryProblem(entry.name, "it changed during the copy.");
      sent += bytesRead;
      // The archive keeps the chunk until its reader takes it, so the buffer cannot be shared.
      if (!sink.write(Buffer.from(buffer.subarray(0, bytesRead)))) await writable(sink);
      if (sink.destroyed) await finished;
    }
    sink.end(null);
    await finished;
  } finally {
    await file.close();
  }
};

const send: TransferFolderPort["send"] = async (root, write, signal) => {
  const entries = await listEntries(root);
  const archive = pack();
  const produced = (async () => {
    for (const entry of entries) {
      signal.throwIfAborted();
      if (entry.type === "file")
        await named(entry.name, () => sendFile(archive, root, entry, signal));
      else archive.entry(headerOf(entry));
    }
    archive.finalize();
  })();
  // A failed file ends the archive, so the loop below stops too.
  produced.catch((cause: unknown) => archive.destroy(toError(cause)));
  try {
    for await (const chunk of archive) await write(bytesSchema.parse(chunk));
  } catch (cause) {
    archive.destroy(toError(cause));
    await produced;
    throw cause;
  }
  await produced;
};

const WINDOWS_REFUSED_NAME = /[<>:"|?*\\]|[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
const isRefusedByWindows = (part: string) =>
  WINDOWS_REFUSED_NAME.test(part) || [...part].some((character) => character < " ");

/** The path of an entry in the folder. Its parent must be a folder that this archive created. */
const requireTarget = (root: string, name: string, folders: ReadonlySet<string>) => {
  const parts = name.split("/");
  if (parts.some((part) => part === "" || part === "." || part === ".." || part.includes("\0")))
    throw entryProblem(name, "its path leaves the folder.");
  if (process.platform === "win32" && parts.some(isRefusedByWindows))
    throw entryProblem(name, "Windows does not support this name.");
  const parent = parts.slice(0, -1).join("/");
  if (!folders.has(parent)) throw entryProblem(name, "its parent folder is not in the archive.");
  return path.join(root, ...parts);
};

const collision = (name: string, work: () => Promise<void>) =>
  named(name, async () => {
    try {
      await work();
    } catch (cause) {
      if (hasErrorCode(cause, "EEXIST"))
        throw entryProblem(name, "another entry has the same name on the destination.", cause);
      throw cause;
    }
  });

const paxTimeSchema = z.object({ mtime: z.coerce.number() });
/** The modification time in seconds. */
const modifiedAt = ({ pax, mtime }: Pick<Header, "pax" | "mtime">): number =>
  paxTimeSchema.safeParse(pax).data?.mtime ?? mtime.getTime() / 1000;

const receive: TransferFolderPort["receive"] = async (root, chunks, signal) => {
  const archive = extract();
  const fed = (async () => {
    for await (const chunk of chunks) {
      signal.throwIfAborted();
      if (archive.destroyed) return;
      if (!archive.write(chunk)) await writable(archive);
    }
    archive.end(null);
  })();
  fed.catch((cause: unknown) => archive.destroy(toError(cause)));
  const folders = new Map<string, Header>();
  const created = new Set([""]);
  const links: Header[] = [];
  for await (const entry of archive) {
    signal.throwIfAborted();
    const { header } = entry;
    // The archive format ends the path of a folder with a slash.
    const name = header.name.replace(/\/$/, "");
    if (header.type === "symlink") {
      links.push({ ...header, name });
      entry.resume();
    } else if (header.type === "directory") {
      const target = requireTarget(root, name, created);
      await collision(name, () => plainFiles.mkdir(target, { mode: PRIVATE_FOLDER }));
      created.add(name);
      folders.set(name, header);
      entry.resume();
    } else if (header.type === "file") {
      const target = requireTarget(root, name, created);
      await collision(name, async () => {
        const file = await plainFiles.open(target, "wx", PRIVATE_FILE);
        try {
          for await (const chunk of entry) await file.writeFile(bytesSchema.parse(chunk));
          await file.chmod(header.mode & PERMISSIONS);
          await file.utimes(modifiedAt(header), modifiedAt(header));
        } finally {
          await file.close();
        }
      });
    } else throw entryProblem(name, `the archive has the unsupported type ${header.type}.`);
  }
  await fed;
  // Links come last, so no file of the archive can go through one.
  for (const link of links) {
    const { name } = link;
    const target = requireTarget(root, name, created);
    await collision(name, async () => {
      await plainFiles.symlink(link.linkname, target);
      const time = modifiedAt(link);
      await plainFiles.lutimes(target, time, time);
    });
  }
  // A new entry changes the time of its folder, so the deepest folders get their values first.
  for (const [name, header] of [...folders].reverse()) {
    const target = path.join(root, ...name.split("/"));
    await named(name, async () => {
      await plainFiles.utimes(target, modifiedAt(header), modifiedAt(header));
      await plainFiles.chmod(target, header.mode & PERMISSIONS);
    });
  }
};

export const createTransferFolder = (): TransferFolderPort => ({
  fingerprint: (directory) =>
    Effect.tryPromise({
      try: async () => {
        const hash = createHash("sha256");
        for (const { name, type, size, mode, mtimeMs, linkTarget } of await listEntries(directory))
          hash.update(`${JSON.stringify([name, type, size, mode, mtimeMs, linkTarget])}\n`);
        return hash.digest("hex");
      },
      catch: toHostValidationError,
    }),
  send,
  receive,
});
