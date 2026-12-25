import { describe, expect, test } from "bun:test";
import { gitHubAvatarUrl } from "./git-history-avatar-url";

describe("author photos", () => {
  test("reads the GitHub account from a no-reply email", () => {
    expect(gitHubAvatarUrl("12345+octo-cat@users.noreply.github.com")).toBe(
      "https://avatars.githubusercontent.com/u/12345?s=64&v=4",
    );
    expect(gitHubAvatarUrl(" Octo-Cat@Users.Noreply.GitHub.com ")).toBe(
      "https://github.com/octo-cat.png?size=64",
    );
    expect(gitHubAvatarUrl("ada@example.invalid")).toBeNull();
  });
});
