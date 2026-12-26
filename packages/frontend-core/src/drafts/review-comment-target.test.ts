import { describe, expect, test } from "bun:test";
import { reviewCommentTarget } from "./review-comment-target";

describe("reviewCommentTarget", () => {
  test("names the file and its lines", () => {
    expect(reviewCommentTarget("src/auth/session.ts", 44, 42)).toBe("session.ts:42–44");
    expect(reviewCommentTarget("README.md", 7, 7)).toBe("README.md:7");
  });
});
