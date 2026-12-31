import { expect, test } from "bun:test";
import { createStagedFiles } from "./staged-files";

const picture = { name: "a.png", type: "image/png", size: 4 };

test("finds the device file of a copy only on its runner, and not after a failed copy", async () => {
  let path: string | null = "/staged/a.png";
  const files = createStagedFiles(async () => {
    if (path === null) throw new Error("offline");
    return path;
  });
  const copy = { path };

  expect(await files.stage(picture, "runner-1")).toBe(path);
  expect(files.localFile("runner-1", copy)).toBe(picture);
  expect(files.localFile("runner-2", copy)).toBeNull();

  path = null;
  await expect(files.stage(picture, "runner-2")).rejects.toThrow("offline");
  expect(files.localFile("runner-2", copy)).toBeNull();
});

test("finds the device file of a copy that a message reports with its content", async () => {
  const files = createStagedFiles(async () => "/staged/a.png");
  await files.stage(picture, "runner-1");
  const path = "data:image/png;base64,YWJjZA==";

  expect(files.localFile("runner-1", { path, stagedPath: "/staged/a.png" })).toBe(picture);
  expect(files.localFile("runner-1", { path })).toBeNull();
});
