import type { RunnerAttachments } from "../../../application/attachments/local-attachment-service";
import { createSerialGate } from "../../../effect/serial-gate";
import { constants, copyFile, mkdtemp, rm, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Effect } from "effect";
import { readStagedAttachmentOriginalName } from "../../../application/attachments/local-attachment-index";
import { BrowserServiceError } from "../../../application/browser/browser-service-error";
import { errorMessage } from "../../../effect/host-errors";

/** Paths outside the staging folder belong to a native file chooser. Never move those files. */
export function createBrowserTabFiles(
  stage: () => string,
  native: boolean,
  stageBytes: RunnerAttachments["stageBytes"],
) {
  const gate = createSerialGate();
  const directories = new Map<string, Set<string>>();
  const failure = (cause: unknown) =>
    new BrowserServiceError({
      operation: "browser.files",
      code: "browser_action_failed",
      message: "Cannot prepare browser files. " + errorMessage(cause),
    });
  const prepare = async (tabId: string, paths: string[], staged: ReadonlySet<string>) => {
    const result: string[] = [];
    const created: string[] = [];
    try {
      for (const path of paths) {
        if (dirname(path) !== stage()) {
          if (!native) throw new Error("Choose a staged attachment on this runner.");
          result.push(path);
          continue;
        }
        if (!staged.has(path)) throw new Error("Choose a file staged for this prompt.");
        const name = readStagedAttachmentOriginalName(basename(path));
        if (
          !name ||
          name === "." ||
          name === ".." ||
          basename(name) !== name ||
          !(await lstat(path)).isFile()
        )
          throw new Error("Choose a regular file.");
        const directory = await mkdtemp(join(tmpdir(), "odt-upload-"));
        created.push(directory);
        const file = join(directory, name);
        // The prompt discards the staged originals. Its directory can be on another volume.
        await copyFile(path, file, constants.COPYFILE_EXCL);
        result.push(file);
      }
    } catch (cause) {
      await Promise.all(
        created.map((directory) => rm(directory, { recursive: true, force: true })),
      );
      throw cause;
    }
    if (created.length) {
      const owned = directories.get(tabId) ?? new Set<string>();
      for (const directory of created) owned.add(directory);
      directories.set(tabId, owned);
    }
    return result;
  };
  return {
    stage: (file: { name: string; bytes: Uint8Array }) =>
      stageBytes(file).pipe(Effect.mapError(failure)),
    discard: (paths: ReadonlySet<string>) =>
      Effect.tryPromise({
        try: async () => {
          await Promise.all([...paths].map((path) => rm(path, { force: true })));
        },
        catch: failure,
      }),
    upload: (tabId: string, paths: string[], staged: ReadonlySet<string>) =>
      gate.run(
        tabId,
        Effect.tryPromise({ try: () => prepare(tabId, paths, staged), catch: failure }),
      ),
    close: (tabId: string) =>
      gate.run(
        tabId,
        Effect.tryPromise({
          try: async () => {
            for (const directory of directories.get(tabId) ?? [])
              await rm(directory, { force: true, recursive: true });
            directories.delete(tabId);
          },
          catch: failure,
        }),
      ),
  };
}
