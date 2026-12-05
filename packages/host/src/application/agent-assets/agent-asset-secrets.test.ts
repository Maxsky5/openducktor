import { describe, expect, test } from "bun:test";
import { redact } from "./agent-asset-secrets";

describe("secret redaction", () => {
  test("cuts long secret values out of a native error", () => {
    expect(redact("token s3cret-token was refused", ["s3cret-token"])).toBe(
      "token ••• was refused",
    );
  });

  test("withholds a native error that holds a short secret value", () => {
    const message = redact('invalid value "abc" for header', ["abc"]);
    expect(message).not.toContain("abc");
    expect(message).toContain("hides the native error");
  });

  test("keeps a native error that holds no secret value", () => {
    expect(redact("file is locked", ["abc", "long-secret"])).toBe("file is locked");
  });
});
