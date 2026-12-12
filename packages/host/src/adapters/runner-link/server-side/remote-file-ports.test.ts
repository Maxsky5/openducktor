import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ABSENT_FILE_REVISION } from "@openducktor/contracts";
import { Effect } from "effect";
import type { RunnerCoreLink } from "../../../test-support/runner-core-link";
import { openRunnerCoreLink } from "../../../test-support/runner-core-link";
import { removeTestDirectory } from "../../../test-support/temp-directory";
import { createRemoteRepositoryFilesPort } from "./remote-file-ports";

const links: RunnerCoreLink[] = [];
const directories: string[] = [];

afterEach(async () => {
  for (const link of links.splice(0)) link.close();
  await Promise.all(directories.splice(0).map(removeTestDirectory));
});

const openLink = async () => {
  const link = await openRunnerCoreLink({});
  links.push(link);
  return link;
};

const makeDirectory = async () => {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), "odt-remote-files-")));
  directories.push(directory);
  return directory;
};

describe("remote repository files port", () => {
  test("reads and publishes the files of a checkout on the runner with the revisions of the server", async () => {
    const root = await makeDirectory();
    await writeFile(path.join(root, "settings.json"), "{}");
    const files = createRemoteRepositoryFilesPort((await openLink()).runner);

    const checkout = await Effect.runPromise(files.openCheckout(root));
    const read = await Effect.runPromise(checkout.readFile("settings.json"));
    expect(read).toEqual({ state: "file", text: "{}", revision: files.revisionOf("{}") });

    const published = await Effect.runPromise(
      checkout.publishFile({
        relativePath: "workflows/build.yml",
        expectedRevision: ABSENT_FILE_REVISION,
        text: "name: build",
      }),
    );
    expect(published).toEqual({ revision: files.revisionOf("name: build") });
    expect(await readFile(path.join(root, "workflows/build.yml"), "utf8")).toBe("name: build");
  });
});
