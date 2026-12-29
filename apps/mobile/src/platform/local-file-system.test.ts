import { expect, mock, test } from "bun:test";

const written = new Map<string, string>();

class Directory {
  readonly uri: string;
  constructor(...parts: string[]) {
    this.uri = parts.join("/");
  }
  create() {}
}

/** `write` ends in a later task, as the async write of expo-file-system does. */
class File {
  readonly uri: string;
  constructor(directory: Directory, name: string) {
    this.uri = `${directory.uri}/${name}`;
  }
  async write(content: string) {
    await new Promise((resolve) => setImmediate(resolve));
    written.set(this.uri, content);
  }
}

test("a restored draft attachment is on the device when its save ends", async () => {
  await mock.module("expo-file-system", () => ({
    Directory,
    File,
    Paths: { document: "file:///documents" },
  }));
  const { localFiles } = await import("./local-file-system");

  await localFiles.saveDraft("digest", null, "aW1hZ2U=");

  expect(written.get(localFiles.draftUri("digest"))).toBe("aW1hZ2U=");
});
