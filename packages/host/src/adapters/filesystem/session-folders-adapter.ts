import path from "node:path";
import { pathStartsWith } from "@openducktor/path-support";
import { Effect } from "effect";
import {
  errorMessage,
  HostOperationError,
  type HostOperationErrorAggregate,
  HostValidationError,
} from "../../effect/host-errors";
import type { MachinePathsPort } from "../../ports/machine-paths-port";
import {
  dataFolderInRepositoryError,
  type MachineSessionFoldersPort,
  type SessionFolderEntry,
  type SessionFolderError,
} from "../../ports/session-folders-port";
import { existingStat } from "./existing-stat";
import { hasErrorCode } from "./filesystem-error-code";
import { plainFiles } from "./plain-files";
import { resolvePathThroughExistingAncestor } from "./resolve-existing-ancestor";

type SessionFolderDependencies = {
  paths: Pick<MachinePathsPort, "dataFolder" | "sessionFoldersRoot">;
  /** Releases the watchers of the runtimes on a folder, before its removal. */
  releaseDirectory: (directory: string) => Effect.Effect<void, HostOperationErrorAggregate>;
  /** Releases the watchers of the runtimes on a folder, then removes it and its files. */
  removeDirectory: (directory: string) => Effect.Effect<void, HostOperationErrorAggregate>;
};

/** The nearest folder with a `.git` entry, from `directory` up, or null. */
const findRepository = async (directory: string): Promise<string | null> => {
  if (await existingStat(path.join(directory, ".git"))) return directory;
  const parent = path.dirname(directory);
  return parent === directory ? null : findRepository(parent);
};

const UNLISTED_FOLDERS: ReadonlySet<string> = new Set([".git", "node_modules"]);

const listEntries = async (root: string): Promise<SessionFolderEntry[]> => {
  const entries: SessionFolderEntry[] = [];
  const pending = [""];
  for (let parent = pending.pop(); parent !== undefined; parent = pending.pop()) {
    for (const entry of await readFolderEntries(root, parent)) {
      const name = parent ? `${parent}/${entry.name}` : entry.name;
      const isDirectory = entry.isDirectory();
      entries.push({ path: name, kind: isDirectory ? "directory" : "file" });
      if (isDirectory && !UNLISTED_FOLDERS.has(entry.name)) pending.push(name);
    }
  }
  return entries;
};

/** An agent can remove a folder while the list runs. Such a folder has no entries. */
const readFolderEntries = async (root: string, parent: string) => {
  try {
    return await plainFiles.readdir(path.join(root, parent), { withFileTypes: true });
  } catch (cause) {
    if (parent !== "" && hasErrorCode(cause, "ENOENT")) return [];
    throw cause;
  }
};

const attempt = <Value>(operation: string, run: () => Promise<Value>, folder: string) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new HostOperationError({
        operation,
        message: `Could not access the session folder ${folder}: ${errorMessage(cause)}`,
        cause,
        details: { workingDirectory: folder },
      }),
  });

const invalidFolder = (message: string) =>
  new HostValidationError({ field: "workingDirectory", message });

/** The session folders below the data folder of a runner. */
export const createSessionFoldersAdapter = ({
  paths,
  releaseDirectory,
  removeDirectory,
}: SessionFolderDependencies): MachineSessionFoldersPort => {
  const root = () => {
    const folder = path.resolve(paths.sessionFoldersRoot());
    return attempt("sessionFolders.root", () => resolvePathThroughExistingAncestor(folder), folder);
  };
  const dataFolder = () => {
    const folder = path.resolve(paths.dataFolder());
    return attempt(
      "sessionFolders.dataFolder",
      () => resolvePathThroughExistingAncestor(folder),
      folder,
    );
  };

  /** Fails when the data folder is in a Git repository. It reads the disk and starts no Git. */
  const requireOutsideRepository = Effect.gen(function* () {
    const folder = yield* dataFolder();
    const repositoryPath = yield* attempt(
      "sessionFolders.findRepository",
      () => findRepository(folder),
      folder,
    );
    if (repositoryPath !== null)
      return yield* dataFolderInRepositoryError({ dataFolder: folder, repositoryPath });
  });

  /** The path of a direct child of the root. Every other path is refused before any change. */
  const requireChild = (workingDirectory: string) =>
    Effect.gen(function* () {
      const parent = yield* root();
      const folder = path.resolve(workingDirectory);
      const canonical = yield* attempt(
        "sessionFolders.resolve",
        async () =>
          path.join(
            await resolvePathThroughExistingAncestor(path.dirname(folder)),
            path.basename(folder),
          ),
        folder,
      );
      if (path.relative(parent, canonical) !== path.basename(canonical))
        return yield* invalidFolder(
          `This folder is not a session folder of OpenDucktor: ${workingDirectory}. Select a No project session again.`,
        );
      return canonical;
    });

  /** The session folder on the disk, or null. A link or a file at the path is refused. */
  const readFolder = (folder: string) =>
    attempt("sessionFolders.read", () => existingStat(folder), folder).pipe(
      Effect.flatMap((stats) => {
        if (stats === null) return Effect.succeed(null);
        if (!stats.isDirectory())
          return Effect.fail(
            invalidFolder(
              `The session folder is not a folder anymore: ${folder}. Move this file or link away, then try again.`,
            ),
          );
        return Effect.succeed(folder);
      }),
    );

  const createFolder = (folder: string): Effect.Effect<string, SessionFolderError> =>
    attempt(
      "sessionFolders.create",
      async () => {
        await plainFiles.mkdir(path.dirname(folder), { recursive: true });
        // Not recursive, so an existing folder fails and two sessions never share one.
        await plainFiles.mkdir(folder);
        return folder;
      },
      folder,
    );

  const requireFolder = (workingDirectory: string) =>
    Effect.gen(function* () {
      const folder = yield* requireChild(workingDirectory);
      if ((yield* readFolder(folder)) !== null) return folder;
      return yield* invalidFolder(
        `The folder of this session no longer exists: ${workingDirectory}. Archive the session and restore it to get an empty folder at the same path. If the session never started, retry the start.`,
      );
    });

  const plan = ({ folderName }: { folderName: string }) =>
    Effect.gen(function* () {
      const folder = yield* requireChild(path.join(yield* root(), folderName));
      yield* requireOutsideRepository;
      return folder;
    });

  const findInside: MachineSessionFoldersPort["findInside"] = ({ directories }) =>
    Effect.gen(function* () {
      const parent = yield* root();
      return yield* Effect.filter(directories, (directory) => {
        const folder = path.resolve(directory);
        return attempt(
          "sessionFolders.findInside",
          () => resolvePathThroughExistingAncestor(folder),
          folder,
        ).pipe(Effect.map((canonical) => pathStartsWith(canonical, parent)));
      });
    });

  return {
    dataFolder,
    root,
    plan,
    findInside,
    create: (input) => plan(input).pipe(Effect.flatMap(createFolder)),
    recreate: ({ workingDirectory }) =>
      Effect.gen(function* () {
        const folder = yield* requireChild(workingDirectory);
        if ((yield* readFolder(folder)) !== null) return folder;
        yield* requireOutsideRepository;
        return yield* createFolder(folder);
      }),
    discardEmpty: ({ workingDirectory }) =>
      Effect.gen(function* () {
        const folder = yield* requireChild(workingDirectory);
        if ((yield* readFolder(folder)) === null) return { removed: true };
        const entries = yield* attempt(
          "sessionFolders.discardEmpty",
          () => plainFiles.readdir(folder),
          folder,
        );
        if (entries.length > 0) return { removed: false };
        yield* releaseDirectory(folder);
        return yield* attempt(
          "sessionFolders.discardEmpty",
          async () => {
            try {
              await plainFiles.rmdir(folder);
              return { removed: true };
            } catch (cause) {
              if (hasErrorCode(cause, "ENOENT")) return { removed: true };
              // A process wrote a file after the read.
              if (hasErrorCode(cause, "ENOTEMPTY")) return { removed: false };
              throw cause;
            }
          },
          folder,
        );
      }),
    remove: ({ workingDirectory }) =>
      Effect.gen(function* () {
        const folder = yield* requireChild(workingDirectory);
        if ((yield* readFolder(folder)) !== null) yield* removeDirectory(folder);
      }),
    requireFolder,
    listEntries: (workingDirectory) =>
      requireFolder(workingDirectory).pipe(
        Effect.flatMap((folder) =>
          attempt("sessionFolders.listEntries", () => listEntries(folder), folder),
        ),
      ),
    listFolders: () =>
      root().pipe(
        Effect.flatMap((folder) =>
          attempt(
            "sessionFolders.listFolders",
            async () => {
              if ((await existingStat(folder)) === null) return [];
              const entries = await plainFiles.readdir(folder, { withFileTypes: true });
              return entries.flatMap((entry) =>
                entry.isDirectory() ? [path.join(folder, entry.name)] : [],
              );
            },
            folder,
          ),
        ),
      ),
  };
};
