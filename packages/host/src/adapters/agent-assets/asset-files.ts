import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import {
  HostOperationError,
  type HostOperationErrorAggregate,
  isPathNotFoundError,
} from "../../effect/host-errors";
import { fileError, realDestination, requireInside } from "./asset-paths";

export type AssetTextFile = { readonly text: string; readonly revision: string };

export const hashText = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 32);

const newFileMode = (path: string) => (path.endsWith(".md") ? 0o644 : 0o600);

export const readAssetText = (
  path: string,
): Effect.Effect<AssetTextFile | null, HostOperationErrorAggregate> =>
  Effect.tryPromise({
    try: async () => {
      const info = await stat(path);
      if (!info.isFile()) throw new Error("The path is not a file.");
      const text = await readFile(path, "utf8");
      return { text, revision: hashText(text) };
    },
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) =>
      isPathNotFoundError(cause)
        ? Effect.succeed(null)
        : Effect.fail(fileError("read", path, cause, "Could not read the asset file")),
    ),
  );

export const listAssetFolder = (
  path: string,
): Effect.Effect<
  ReadonlyArray<{ name: string; isDirectory: boolean; isFile: boolean }>,
  HostOperationErrorAggregate
> =>
  Effect.tryPromise({
    try: async () => {
      const entries = await readdir(path, { withFileTypes: true });
      return Promise.all(
        entries.map(async (entry) => {
          if (!entry.isSymbolicLink()) {
            return { name: entry.name, isDirectory: entry.isDirectory(), isFile: entry.isFile() };
          }
          const target = await stat(join(path, entry.name)).catch((cause: unknown) => {
            if (isPathNotFoundError(cause)) return null;
            throw cause;
          });
          return {
            name: entry.name,
            isDirectory: target?.isDirectory() ?? false,
            isFile: target?.isFile() ?? false,
          };
        }),
      );
    },
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) =>
      isPathNotFoundError(cause)
        ? Effect.succeed([])
        : Effect.fail(fileError("list", path, cause, "Could not list the asset folder")),
    ),
  );

export const writeAssetText = (input: {
  path: string;
  text: string;
  expectedRevision: string | null;
  root: string | null;
}): Effect.Effect<void, HostOperationErrorAggregate> =>
  Effect.gen(function* () {
    const current = yield* readAssetText(input.path);
    const currentRevision = current?.revision ?? null;
    if (currentRevision !== input.expectedRevision) {
      return yield* new HostOperationError({
        operation: "agentAssets.write",
        message:
          input.expectedRevision === null
            ? `The file ${input.path} already exists. Reload the agent assets and try again.`
            : `The file ${input.path} changed after it was loaded. Reload the agent assets and try again.`,
        details: { path: input.path, reason: "stale_revision" },
      });
    }
    yield* Effect.tryPromise({
      try: async () => {
        const target = await requireInside(input.root, input.path);
        const mode = current ? (await stat(target)).mode & 0o777 : newFileMode(input.path);
        await mkdir(dirname(target), { recursive: true });
        const temporary = join(dirname(target), `.${randomUUID()}.odt-tmp`);
        try {
          await writeFile(temporary, input.text, { encoding: "utf8", flag: "wx", mode: 0o600 });
          await chmod(temporary, mode);
          await rename(temporary, target);
        } catch (cause) {
          await rm(temporary, { force: true });
          throw cause;
        }
      },
      catch: (cause) => fileError("write", input.path, cause, "Could not write the asset file"),
    });
  });

export const editAssetFile = <E>(
  path: string,
  root: string | null,
  render: (text: string, exists: boolean) => Effect.Effect<string, E>,
): Effect.Effect<void, HostOperationErrorAggregate | E> =>
  Effect.gen(function* () {
    const file = yield* readAssetText(path);
    const text = yield* render(file?.text ?? "", file !== null);
    yield* writeAssetText({ path, text, expectedRevision: file?.revision ?? null, root });
  });

export const removeAssetPath = (
  path: string,
  root: string | null,
): Effect.Effect<void, HostOperationErrorAggregate> =>
  Effect.tryPromise({
    try: async () => {
      await requireInside(root, dirname(path));
      await rm(path, { recursive: true, force: false });
    },
    catch: (cause) => fileError("remove", path, cause, "Could not remove the asset"),
  });

export const moveAssetPath = (
  from: string,
  to: string,
  root: string | null,
): Effect.Effect<void, HostOperationErrorAggregate> =>
  Effect.tryPromise({
    try: async () => {
      await requireInside(root, dirname(from));
      await requireInside(root, dirname(to));
      const exists = await lstat(to).then(
        () => true,
        (cause: unknown) => {
          if (isPathNotFoundError(cause)) return false;
          throw cause;
        },
      );
      if (exists) throw new Error(`${to} already exists.`);
      await mkdir(dirname(to), { recursive: true });
      await rename(from, to);
    },
    catch: (cause) => fileError("move", from, cause, "Could not rename the asset"),
  });

/** Copies the folder `from` to the new folder `to`, without `skip`. A link stays a link. */
export const copyAssetFolder = (input: {
  from: string;
  to: string;
  skip: string;
  root: string | null;
}): Effect.Effect<void, HostOperationErrorAggregate> =>
  Effect.tryPromise({
    try: async () => {
      await requireInside(input.root, dirname(input.to));
      // A linked skill folder must give its files. A copy of the link would share the source file.
      const from = await realpath(input.from);
      const skipped = join(from, input.skip);
      await cp(from, input.to, {
        recursive: true,
        errorOnExist: true,
        force: false,
        verbatimSymlinks: true,
        filter: (path) => path !== skipped,
      });
    },
    catch: (cause) => fileError("copy", input.from, cause, "Could not copy the files of the skill"),
  });

export const pathExists = (path: string): Effect.Effect<boolean, HostOperationErrorAggregate> =>
  Effect.tryPromise({
    try: () =>
      stat(path).then(
        () => true,
        (cause: unknown) => {
          if (isPathNotFoundError(cause)) return false;
          throw cause;
        },
      ),
    catch: (cause) => fileError("check", path, cause, "Could not check the asset path"),
  });

export const readAssetTextOrFailure = (path: string) =>
  readAssetText(path).pipe(
    Effect.map((file) => ({ file, failure: null })),
    Effect.catch((error) =>
      Effect.succeed({
        file: null,
        failure: `${path} cannot be read (${error.message}). OpenDucktor lists no entries from it, and the runtime catalog lists the entries that the runtime loads. Fix the file permissions.`,
      }),
    ),
  );

export const realAssetPath = (path: string): Effect.Effect<string, HostOperationErrorAggregate> =>
  Effect.tryPromise({
    try: () => realDestination(path),
    catch: (cause) => fileError("resolve", path, cause, "Could not resolve the asset path"),
  });
