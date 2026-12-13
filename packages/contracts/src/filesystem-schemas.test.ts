import { describe, expect, test } from "bun:test";
import {
  hostInvokeFailureSchema,
  workspaceTextFileReadInputSchema,
  workspaceTextFileReadResultSchema,
  workspaceTextFileWriteInputSchema,
  workspaceTextFileWriteResultSchema,
} from "./index";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

const textResult = {
  kind: "text" as const,
  rootPath: "/repo",
  relativePath: "src/index.ts",
  contents: "export {};",
  size: 10,
  mtimeMs: 1,
  revision: `sha256:${"a".repeat(64)}`,
};

describe("workspace text file contracts", () => {
  test("requires an opaque revision on text reads and writes", () => {
    expect(workspaceTextFileReadResultSchema.parse(textResult)).toEqual(textResult);
    expect(workspaceTextFileWriteResultSchema.parse(textResult)).toEqual(textResult);
    expect(
      workspaceTextFileWriteInputSchema.parse({
        runnerId: RUNNER_ID,
        rootPath: textResult.rootPath,
        relativePath: textResult.relativePath,
        contents: textResult.contents,
        revision: textResult.revision,
      }),
    ).toMatchObject({ revision: textResult.revision });
    expect(
      workspaceTextFileReadResultSchema.safeParse({ ...textResult, revision: undefined }).success,
    ).toBe(false);
  });

  test("restricts media previews to supported audio and video types", () => {
    const media = {
      kind: "media",
      rootPath: "/repo",
      relativePath: "clip.mp4",
      size: 3,
      mtimeMs: 0,
      revision: "v1",
      streamId: crypto.randomUUID(),
      mime: "video/mp4",
    };
    expect(workspaceTextFileReadResultSchema.parse(media)).toEqual(media);
    expect(
      workspaceTextFileReadResultSchema.safeParse({ ...media, mime: "text/html" }).success,
    ).toBe(false);
  });

  test("rejects unknown write input fields", () => {
    expect(
      workspaceTextFileWriteInputSchema.safeParse({
        runnerId: RUNNER_ID,
        rootPath: "/repo",
        relativePath: "README.md",
        contents: "ok",
        revision: "revision-1",
        force: true,
      }).success,
    ).toBe(false);
  });

  test("accepts a chat scope and rejects a local scope with a session", () => {
    const fields = { runnerId: RUNNER_ID, rootPath: "/repo", relativePath: "README.md" };
    const session = { workspaceId: "fairnest", sessionId: "chat-1" };
    expect(
      workspaceTextFileReadInputSchema.parse({ ...fields, scope: { kind: "chat", session } }),
    ).toEqual({ ...fields, scope: { kind: "chat", session } });
    expect(
      workspaceTextFileReadInputSchema.safeParse({ ...fields, scope: { kind: "local", session } })
        .success,
    ).toBe(false);
  });

  test("rejects unknown write result fields", () => {
    expect(
      workspaceTextFileWriteResultSchema.safeParse({ ...textResult, unexpected: true }).success,
    ).toBe(false);
  });

  test("parses structured workspace write failures", () => {
    expect(
      hostInvokeFailureSchema.parse({
        kind: "workspace_text_file_write",
        workspaceTextFileWriteFailure: {
          code: "stale_revision",
          message: "The file changed after it was loaded.",
          rootPath: "/repo",
          relativePath: "README.md",
        },
      }),
    ).toMatchObject({
      kind: "workspace_text_file_write",
      workspaceTextFileWriteFailure: { code: "stale_revision" },
    });
  });
});
