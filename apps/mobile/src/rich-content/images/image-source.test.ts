import { describe, expect, test } from "bun:test";
import { classifyImageSource } from "./image-source";

describe("classifyImageSource", () => {
  test("reads task asset references", () => {
    expect(classifyImageSource("odt-asset:3f2504e0-4f89-41d3-9a0c-0305e82c3301")).toEqual({
      kind: "task_asset",
      assetId: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
    });
    expect(classifyImageSource("odt-asset:not-a-uuid")).toEqual({
      kind: "unsupported",
      reason: "The task image reference is not valid.",
    });
  });

  test("reads host local raster image paths, file URLs, and repo-relative paths", () => {
    expect(classifyImageSource("file:///tmp/shot%201.png")).toEqual({
      kind: "local_file",
      path: "/tmp/shot 1.png",
    });
    expect(classifyImageSource("/repo/screens/home.webp")).toEqual({
      kind: "local_file",
      path: "/repo/screens/home.webp",
    });
    expect(classifyImageSource("apps/docs/screen.webp", null, "/repo")).toEqual({
      kind: "local_file",
      path: "/repo/apps/docs/screen.webp",
    });
  });

  test("reads web images", () => {
    expect(classifyImageSource("https://example.com/a.png")).toEqual({
      kind: "remote",
      url: "https://example.com/a.png",
    });
  });

  test("loads GitHub issue attachments through the host for a task from a GitHub issue", () => {
    const url = "https://github.com/user-attachments/assets/0f3c2a5e-1b2c-4d5e-8f90-123456789abc";
    const context = {
      workspaceId: "w",
      taskId: "t",
      issue: { providerId: "github" },
    };
    expect(classifyImageSource(url, context)).toEqual({ kind: "issue_image", url });
    expect(classifyImageSource(url, { ...context, issue: null }).kind).toBe("remote");
    expect(classifyImageSource(url, { ...context, issue: { providerId: "azure" } }).kind).toBe(
      "remote",
    );
  });

  test("loads GitLab project uploads through the host for a task from a GitLab issue", () => {
    const url = "https://gitlab.com/group/project/uploads/0123456789abcdef0123456789abcdef/a.png";
    const context = {
      workspaceId: "w",
      taskId: "t",
      issue: { providerId: "gitlab" },
    };
    expect(classifyImageSource(url, context)).toEqual({ kind: "issue_image", url });
    expect(classifyImageSource(url, { ...context, issue: null }).kind).toBe("remote");
    expect(classifyImageSource(url, { ...context, issue: { providerId: "github" } }).kind).toBe(
      "remote",
    );
  });

  test.each([
    "data:image/png;base64,AAAA",
    "file:///tmp/notes.txt",
    "/tmp/icon.svg",
    "images/a.png",
    "javascript:x",
  ])("does not show %s", (url) => {
    expect(classifyImageSource(url).kind).toBe("unsupported");
  });
});
