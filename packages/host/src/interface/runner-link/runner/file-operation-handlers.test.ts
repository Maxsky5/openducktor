import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { createFilesystemAdapter } from "../../../adapters/filesystem/filesystem-adapter";
import { createFilesystemOperationHandlers } from "./file-operation-handlers";

test("session paths name entries inside the runner's canonical working directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "odt-session-entry-"));
  const workingDirectory = join(root, "checkout");
  const outside = join(root, "checkout-other");
  const handlers = createFilesystemOperationHandlers(createFilesystemAdapter());
  const entry = (path: string) =>
    Effect.runPromise(
      handlers["filesystem.sessionEntry"](
        { workingDirectory, path },
        new AbortController().signal,
        undefined,
      ),
    );
  try {
    await mkdir(workingDirectory);
    await mkdir(outside);
    await writeFile(join(workingDirectory, "..internal"), "yes");
    await writeFile(join(outside, "not-shared"), "no");
    await symlink(outside, join(workingDirectory, "link"), "junction");
    expect(await entry(join(workingDirectory, "..internal"))).toEqual({
      path: "..internal",
      directory: false,
    });
    expect(await entry("missing")).toBeNull();
    expect(await entry(".")).toBeNull();
    expect(await entry("..")).toBeNull();
    expect(await entry("../checkout-other/not-shared")).toBeNull();
    expect(await entry("link/not-shared")).toBeNull();
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
