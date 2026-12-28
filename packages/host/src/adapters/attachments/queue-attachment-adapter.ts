import { constants } from "node:fs";
import {
  access,
  lstat,
  chmod,
  copyFile,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
} from "node:fs/promises";
import path from "node:path";
import type { AgentSessionUserMessagePart } from "@openducktor/contracts";
import { Effect } from "effect";
import {
  hasNestedNodeErrorCode,
  HostOperationError,
  isPathNotFoundError,
} from "../../effect/host-errors";
import type { LocalAttachmentPort } from "../../ports/local-attachment-port";
import type { QueueAttachments, QueueEntryRef } from "../../ports/queue-attachment-port";

type Part = AgentSessionUserMessagePart;

const inside = (root: string, file: string) => {
  const relative = path.relative(root, file);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
};

const io = <A>(message: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new HostOperationError({ operation: "messageQueue.attachments", message, cause }),
  });

const requireFile = async (file: string) => {
  const canonical = await realpath(file);
  if (!(await stat(canonical)).isFile()) throw new Error("Attachment is not a regular file");
  await access(canonical, constants.R_OK);
  return canonical;
};

const copyAtomically = async (source: string, dest: string) => {
  const temp = path.join(path.dirname(dest), `.tmp-${crypto.randomUUID()}`);
  try {
    await copyFile(source, temp, constants.COPYFILE_EXCL);
    await chmod(temp, 0o600);
    await rename(temp, dest);
  } finally {
    await rm(temp, { force: true });
  }
};

const missingEntries = async (parts: readonly Part[]) => {
  const unavailable: { id: string; name: string }[] = [];
  for (const part of parts) {
    if (part.kind !== "attachment") continue;
    try {
      await requireFile(part.attachment.path);
    } catch {
      unavailable.push({ id: part.attachment.id, name: part.attachment.name });
    }
  }
  return unavailable;
};

const component = (value: string) => {
  if (!value || value === "." || value === ".." || /[/\\]/.test(value))
    throw new Error("Invalid queue attachment path component");
  return value;
};

const readDir = async (directory: string) => {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isPathNotFoundError(error)) return [];
    throw error;
  }
};

const removeIfEmpty = async (directory: string) => {
  try {
    await rmdir(directory);
  } catch (cause) {
    if (!isPathNotFoundError(cause) && !hasNestedNodeErrorCode(cause, "ENOTEMPTY")) throw cause;
  }
};

/** Stores the attachments of each queued entry in `<queueDirectory>/<workspaceId>/<submissionId>`. */
export const createQueueAttachments = (
  port: LocalAttachmentPort,
  queueDirectory: string,
): QueueAttachments => {
  const workspaceFolder = (workspaceId: string) =>
    path.join(queueDirectory, component(workspaceId));
  const entryFolder = (entry: QueueEntryRef) =>
    path.join(workspaceFolder(entry.workspaceId), component(entry.submissionId));
  const keptNames = (folder: string, parts: readonly Part[]) =>
    new Set(
      parts.flatMap((part) =>
        part.kind === "attachment" && path.dirname(path.resolve(part.attachment.path)) === folder
          ? [path.basename(part.attachment.path)]
          : [],
      ),
    );
  const pruneFolder = async (folder: string, names: ReadonlySet<string>) => {
    for (const file of await readDir(folder))
      if (!names.has(file.name))
        await rm(path.join(folder, file.name), { recursive: true, force: true });
    await removeIfEmpty(folder);
  };

  return {
    keep: (entry, parts) =>
      Effect.forEach(parts, (part): Effect.Effect<Part, HostOperationError> => {
        if (part.kind !== "attachment") return Effect.succeed(part);
        const { attachment } = part;
        return io(
          `Could not keep ${attachment.name} in the queue. Attach the file again and retry.`,
          async () => {
            const folder = entryFolder(entry);
            const dest = path.join(folder, path.basename(attachment.path));
            const source = await requireFile(attachment.path);
            if (path.resolve(attachment.path) === dest) {
              if (!inside(await realpath(folder), source))
                throw new Error("Attachment is outside its queue folder");
              return part;
            }
            if (!inside(await realpath(port.stageDirectory()), source))
              throw new Error("Attachment is outside the staging directory");
            await mkdir(folder, { recursive: true, mode: 0o700 });
            if (!inside(await realpath(queueDirectory), await realpath(folder)))
              throw new Error("Queue attachment folder is outside host storage");
            await copyAtomically(source, dest);
            return { ...part, attachment: { ...attachment, path: dest } };
          },
        );
      }),
    verify: (parts) =>
      io("Could not check the queued attachments. Reopen the session and try again.", () =>
        missingEntries(parts),
      ),
    materialize: (parts) =>
      Effect.gen(function* () {
        const unavailable = yield* io("Could not check the queued attachments.", () =>
          missingEntries(parts),
        );
        if (unavailable.length)
          return yield* new HostOperationError({
            operation: "messageQueue.attachments",
            message: `Cannot read queued attachments: ${unavailable.map(({ name }) => name).join(", ")}. Remove or replace these attachments before sending.`,
          });
        return yield* Effect.forEach(parts, (part): Effect.Effect<Part, HostOperationError> => {
          if (part.kind !== "attachment" || !inside(queueDirectory, part.attachment.path))
            return Effect.succeed(part);
          const { attachment } = part;
          return io(
            `Could not prepare ${attachment.name} for delivery. Remove or replace it and try again.`,
            async () => {
              const source = await requireFile(attachment.path);
              if (!inside(await realpath(queueDirectory), source))
                throw new Error("Attachment is outside the queue directory");
              const stageDirectory = port.stageDirectory();
              await mkdir(stageDirectory, { recursive: true, mode: 0o700 });
              const stage = path.join(stageDirectory, path.basename(attachment.path));
              try {
                const existing = await requireFile(stage);
                if (!inside(await realpath(stageDirectory), existing))
                  throw new Error("Staged attachment is outside the staging directory");
              } catch (cause) {
                if (!isPathNotFoundError(cause)) throw cause;
                await copyAtomically(source, stage);
              }
              return { ...part, attachment: { ...attachment, path: stage } };
            },
          );
        });
      }),
    prune: (entry, parts) =>
      io(
        "Could not remove unused queue attachments. Check the host storage permissions.",
        async () => {
          const folder = entryFolder(entry);
          try {
            if (
              !(await lstat(workspaceFolder(entry.workspaceId))).isDirectory() ||
              !(await lstat(folder)).isDirectory()
            )
              throw new Error("Cannot prune linked queue folders.");
          } catch (cause) {
            if (isPathNotFoundError(cause)) return;
            throw cause;
          }
          await pruneFolder(folder, keptNames(folder, parts));
          await removeIfEmpty(workspaceFolder(entry.workspaceId));
        },
      ),
    removeWorkspace: (workspaceId) =>
      io("Could not remove attachments of the removed workspace.", () =>
        rm(workspaceFolder(workspaceId), { recursive: true, force: true }),
      ),
    list: () =>
      io("Cannot list the saved queue attachments. Check the runner directory.", async () => {
        const entries: QueueEntryRef[] = [];
        for (const workspace of await readDir(queueDirectory)) {
          if (!workspace.isDirectory()) continue;
          for (const entry of await readDir(workspaceFolder(workspace.name))) {
            if (entry.isDirectory())
              entries.push({ workspaceId: workspace.name, submissionId: entry.name });
          }
        }
        return entries;
      }),
    sweep: (saved) =>
      io("Could not clean the queue attachments. Check the host storage permissions.", async () => {
        const folders = new Map(
          saved.map(({ entry, parts }) => {
            const folder = entryFolder(entry);
            return [folder, keptNames(folder, parts)];
          }),
        );
        for (const workspace of await readDir(queueDirectory)) {
          const workspacePath = path.join(queueDirectory, workspace.name);
          if (!workspace.isDirectory()) {
            await rm(workspacePath, { force: true });
            continue;
          }
          for (const item of await readDir(workspacePath)) {
            const itemPath = path.join(workspacePath, item.name);
            const names = folders.get(itemPath);
            if (names && item.isDirectory()) await pruneFolder(itemPath, names);
            else await rm(itemPath, { recursive: true, force: true });
          }
          await removeIfEmpty(workspacePath);
        }
      }),
  };
};
