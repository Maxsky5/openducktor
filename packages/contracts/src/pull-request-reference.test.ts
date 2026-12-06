import { describe, expect, test } from "bun:test";
import {
  findPullRequestReferences,
  formatPullRequestReferenceText,
  type PullRequestReference,
  pullRequestReferenceSchema,
  shortenPullRequestReferences,
} from "./pull-request-reference";

const reference = (overrides: Partial<PullRequestReference> = {}): PullRequestReference => ({
  number: 42,
  title: "Fix login",
  url: "https://github.com/acme/app/pull/42",
  ...overrides,
});

describe("pull request reference text", () => {
  test("writes a Markdown link with the number, title, and URL", () => {
    expect(formatPullRequestReferenceText(reference())).toBe(
      "[PR #42: Fix login](https://github.com/acme/app/pull/42)",
    );
  });

  test("escapes brackets and backslashes and joins title lines", () => {
    expect(
      formatPullRequestReferenceText(reference({ title: 'Fix [auth] "login"\\flow\r\nnext' })),
    ).toBe('[PR #42: Fix \\[auth\\] "login"\\\\flow next](https://github.com/acme/app/pull/42)');
  });

  test("percent-encodes whitespace and parentheses in the URL", () => {
    expect(
      formatPullRequestReferenceText(
        reference({ url: "https://dev.azure.com/org/My Project (old)/_git/repo/pullrequest/7" }),
      ),
    ).toBe(
      "[PR #42: Fix login](https://dev.azure.com/org/My%20Project%20%28old%29/_git/repo/pullrequest/7)",
    );
  });

  test.each([
    reference(),
    reference({ title: "Bump @types/node ]( from [1] to \\2" }),
    reference({ title: "a)b(c", url: "https://gitlab.example.com/a/b/-/merge_requests/3" }),
  ])("finds the reference that it wrote: %p", (value) => {
    const text = `See ${formatPullRequestReferenceText(value)} now.`;
    const [match, ...rest] = findPullRequestReferences(text);
    expect(rest).toEqual([]);
    expect(match?.reference).toEqual(value);
    expect(text.slice(match?.start, match?.end)).toBe(formatPullRequestReferenceText(value));
  });

  test("finds several references in order", () => {
    const text = `${formatPullRequestReferenceText(reference())} and ${formatPullRequestReferenceText(
      reference({ number: 7, title: "Other", url: "https://github.com/acme/app/pull/7" }),
    )}`;
    expect(findPullRequestReferences(text).map((match) => match.reference.number)).toEqual([42, 7]);
  });

  test.each([
    "[Fix login](https://github.com/acme/app/pull/42)",
    "[PR #0: Zero](https://github.com/acme/app/pull/0)",
    "[PR #42: ](https://github.com/acme/app/pull/42)",
    "[PR #42: Fix [login]](https://github.com/acme/app/pull/42)",
    "[PR #42: Fix login](javascript:alert(1))",
    "[PR #42: Fix login](ftp://example.com/42)",
    "[PR #42: Fix\nlogin](https://github.com/acme/app/pull/42)",
  ])("leaves other text alone: %p", (text) => {
    expect(findPullRequestReferences(text)).toEqual([]);
  });

  test("accepts only web URLs", () => {
    expect(
      pullRequestReferenceSchema.safeParse(reference({ url: "javascript:alert(1)" })).success,
    ).toBe(false);
  });

  test("shortens each reference to its chip text", () => {
    expect(
      shortenPullRequestReferences(`Fix ${formatPullRequestReferenceText(reference())} today`),
    ).toBe("Fix #42 today");
  });
});
