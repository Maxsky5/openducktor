import { Effect } from "effect";
import type { TransferFilesPort } from "../../ports/transfer-worktree-port";
import { toHostOperationError } from "../../effect/host-errors";
import { browserScreenshotFolder } from "../browser/files/browser-screenshot-file-store";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TransferFile } from "@openducktor/contracts/runner-link";
import { queueAttachmentDirectory } from "./local-attachment-adapter";

export function transferFiles(
  config: string,
  stage: () => string,
  workspaceId: string,
): TransferFilesPort {
  const resolve = (key: TransferFile) => {
    switch (key.kind) {
      case "preview":
        return path.join(config, "session-html-previews", workspaceId, key.id + ".html");
      case "screenshot":
        return path.join(browserScreenshotFolder(config, workspaceId), key.id);
      case "queue":
        return path.join(
          queueAttachmentDirectory(config),
          workspaceId,
          key.submissionId,
          key.basename,
        );
      case "launch":
        return path.join(stage(), key.basename);
    }
  };
  const verify = async (key: TransferFile) => {
    const file = resolve(key);
    const base = key.kind === "launch" ? stage() : config;
    const relative = path.relative(base, path.dirname(file));
    if (
      relative.startsWith("..") ||
      path.isAbsolute(relative) ||
      (await realpath(path.dirname(file))) !== path.join(await realpath(base), relative)
    )
      throw new Error("Attachment is outside the runner store.");
    return file;
  };
  const read = async (key: TransferFile) => {
    try {
      const file = await verify(key);
      if (!(await lstat(file)).isFile()) throw new Error(`Invalid transfer file ${file}`);
      return await readFile(file);
    } catch (e) {
      if (e instanceof Error && "code" in e && e.code === "ENOENT") return null;
      throw e;
    }
  };
  const io = <A>(work: () => Promise<A>) =>
    Effect.tryPromise({
      try: work,
      catch: (cause) => toHostOperationError(cause, "runner.transfer.file"),
    });
  return {
    resolve,
    read: (key) => io(() => read(key)),
    write: (key, bytes) =>
      io(async () => {
        await mkdir(path.dirname(resolve(key)), { recursive: true, mode: 0o700 });
        await writeFile(await verify(key), bytes, { flag: "wx", mode: 0o600 });
      }),
    remove: (key, localName, digest) =>
      io(async () => {
        const bytes = await read(key);
        if (!bytes) return;
        if (
          resolve(key) !== localName ||
          createHash("sha256").update(bytes).digest("hex") !== digest
        )
          throw new Error(`Keep changed file ${localName}.`);
        await unlink(localName);
      }),
  };
}
