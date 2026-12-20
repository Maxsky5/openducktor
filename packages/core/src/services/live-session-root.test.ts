import { describe, expect, test } from "bun:test";
import { liveSessionRootKey } from "./live-session-root";

const parents = (links: Record<string, string>) => (key: string) => links[key] ?? null;

describe("liveSessionRootKey", () => {
  test("walks to the topmost reported ancestor", () => {
    expect(liveSessionRootKey("grandchild", parents({ grandchild: "child", child: "root" }))).toBe(
      "root",
    );
    expect(liveSessionRootKey("root", parents({}))).toBe("root");
  });

  test("ends a parent cycle at the last new session", () => {
    expect(liveSessionRootKey("a", parents({ a: "b", b: "a" }))).toBe("b");
  });
});
