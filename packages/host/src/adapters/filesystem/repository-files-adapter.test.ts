import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ABSENT_FILE_REVISION } from "@openducktor/contracts";
import { Effect } from "effect";
import { createRepositoryFilesAdapter } from "./repository-files-adapter";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

const setup = async () => {
  const parent = await realpath(await mkdtemp(path.join(tmpdir(), "odt-repository-files-")));
  directories.push(parent);
  const root = path.join(parent, "repo");
  const outside = path.join(parent, "outside");
  await mkdir(root);
  await mkdir(outside);
  const files = createRepositoryFilesAdapter();
  return { files, checkout: await run(files.openCheckout(root)), root, outside };
};
const failure = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(Effect.flip(effect));

describe("createRepositoryFilesAdapter", () => {
  test("reads a missing file as missing and a file with a content revision", async () => {
    const { files, checkout, root } = await setup();
    expect(await run(checkout.readFile(".openducktor.json"))).toEqual({ state: "missing" });
    await writeFile(path.join(root, ".openducktor.json"), "{}");
    expect(await run(checkout.readFile(".openducktor.json"))).toEqual({
      state: "file",
      text: "{}",
      revision: files.revisionOf("{}"),
    });
  });

  test("rejects a link that resolves outside the checkout and leaves the target alone", async () => {
    const { files, checkout, root, outside } = await setup();
    await writeFile(path.join(outside, "secret.json"), "secret");
    await symlink(path.join(outside, "secret.json"), path.join(root, ".openducktor.json"));
    const error = await failure(checkout.readFile(".openducktor.json"));
    expect(error.message).toContain("resolves outside the repository");
    const conflict = await failure(
      checkout.publishFile({
        relativePath: ".openducktor.json",
        expectedRevision: files.revisionOf("secret"),
        text: "{}",
      }),
    );
    expect(conflict._tag).toBe("RepositoryFileError");
    expect(await readFile(path.join(outside, "secret.json"), "utf8")).toBe("secret");
  });

  test("rejects a shared folder that is a link outside the checkout", async () => {
    const { checkout, root, outside } = await setup();
    await symlink(outside, path.join(root, ".openducktor"));
    const error = await failure(checkout.listFiles(".openducktor/workflows", ".workflow.yaml"));
    expect(error.message).toContain("resolves outside the repository");
  });

  test("names a dangling link", async () => {
    const { checkout, root } = await setup();
    await symlink(path.join(root, "gone.json"), path.join(root, ".openducktor.json"));
    const error = await failure(checkout.readFile(".openducktor.json"));
    expect(error.message).toContain("link to a file that does not exist");
  });

  test("lists matching files in name order, and nothing for a missing folder", async () => {
    const { checkout, root } = await setup();
    expect(await run(checkout.listFiles(".openducktor/workflows", ".workflow.yaml"))).toEqual([]);
    await mkdir(path.join(root, ".openducktor/workflows"), { recursive: true });
    for (const name of ["b.workflow.yaml", "a.workflow.yaml", "notes.md"])
      await writeFile(path.join(root, ".openducktor/workflows", name), "x");
    expect(await run(checkout.listFiles(".openducktor/workflows", ".workflow.yaml"))).toEqual([
      ".openducktor/workflows/a.workflow.yaml",
      ".openducktor/workflows/b.workflow.yaml",
    ]);
  });

  test("creates an absent file with its folder and replaces a file at the reviewed revision", async () => {
    const { files, checkout, root } = await setup();
    const created = await run(
      checkout.publishFile({
        relativePath: ".openducktor/workflows/a.workflow.yaml",
        expectedRevision: ABSENT_FILE_REVISION,
        text: "one",
      }),
    );
    expect(created.revision).toBe(files.revisionOf("one"));
    await run(
      checkout.publishFile({
        relativePath: ".openducktor/workflows/a.workflow.yaml",
        expectedRevision: created.revision,
        text: "two",
      }),
    );
    expect(await readFile(path.join(root, ".openducktor/workflows/a.workflow.yaml"), "utf8")).toBe(
      "two",
    );
  });

  test("a stale revision or a file created meanwhile is a conflict that keeps the file", async () => {
    const { files, checkout, root } = await setup();
    await writeFile(path.join(root, ".openducktor.json"), "teammate");
    const absent = await failure(
      checkout.publishFile({
        relativePath: ".openducktor.json",
        expectedRevision: ABSENT_FILE_REVISION,
        text: "mine",
      }),
    );
    expect(absent._tag).toBe("RepositoryFileConflictError");
    const stale = await failure(
      checkout.publishFile({
        relativePath: ".openducktor.json",
        expectedRevision: files.revisionOf("older"),
        text: "mine",
      }),
    );
    expect(stale._tag).toBe("RepositoryFileConflictError");
    expect(await readFile(path.join(root, ".openducktor.json"), "utf8")).toBe("teammate");
  });

  test("two saves of the same baseline: one replaces the file and the other is a conflict", async () => {
    const { files, checkout, root } = await setup();
    await writeFile(path.join(root, ".openducktor.json"), "base");
    const save = (text: string) =>
      Effect.runPromise(
        Effect.result(
          checkout.publishFile({
            relativePath: ".openducktor.json",
            expectedRevision: files.revisionOf("base"),
            text,
          }),
        ),
      );
    const results = await Promise.all([save("first"), save("second")]);
    expect(results.map(({ _tag }) => _tag).sort()).toEqual(["Failure", "Success"]);
    const failed = results.find((result) => result._tag === "Failure");
    expect(failed?._tag === "Failure" && failed.failure._tag).toBe("RepositoryFileConflictError");
    const winner = results.findIndex((result) => result._tag === "Success");
    expect(await readFile(path.join(root, ".openducktor.json"), "utf8")).toBe(
      winner === 0 ? "first" : "second",
    );
  });

  test("refuses content larger than the read limit and keeps the file", async () => {
    const { files, checkout, root } = await setup();
    await writeFile(path.join(root, ".openducktor.json"), "base");
    const error = await failure(
      checkout.publishFile({
        relativePath: ".openducktor.json",
        expectedRevision: files.revisionOf("base"),
        text: "x".repeat(1024 * 1024 + 1),
      }),
    );
    expect(error.message).toContain("larger than");
    expect(await readFile(path.join(root, ".openducktor.json"), "utf8")).toBe("base");
  });
  test("removes a file only while it has the expected revision", async () => {
    const { files, checkout, root } = await setup();
    const target = path.join(root, "flow.workflow.yaml");
    await writeFile(target, "one");
    const stale = await failure(
      checkout.removeFile({
        relativePath: "flow.workflow.yaml",
        expectedRevision: files.revisionOf("two"),
      }),
    );
    expect(stale._tag).toBe("RepositoryFileConflictError");
    expect(await readFile(target, "utf8")).toBe("one");
    await run(
      checkout.removeFile({
        relativePath: "flow.workflow.yaml",
        expectedRevision: files.revisionOf("one"),
      }),
    );
    expect(await run(checkout.readFile("flow.workflow.yaml"))).toEqual({ state: "missing" });
    const missing = await failure(
      checkout.removeFile({
        relativePath: "flow.workflow.yaml",
        expectedRevision: ABSENT_FILE_REVISION,
      }),
    );
    expect(missing._tag).toBe("RepositoryFileConflictError");
  });

  test("refuses to remove a link that resolves outside the checkout", async () => {
    const { files, checkout, root, outside } = await setup();
    await writeFile(path.join(outside, "secret.yaml"), "secret");
    await symlink(path.join(outside, "secret.yaml"), path.join(root, "flow.workflow.yaml"));
    const error = await failure(
      checkout.removeFile({
        relativePath: "flow.workflow.yaml",
        expectedRevision: files.revisionOf("secret"),
      }),
    );
    expect(error._tag).toBe("RepositoryFileError");
    expect(await readFile(path.join(outside, "secret.yaml"), "utf8")).toBe("secret");
  });
});
