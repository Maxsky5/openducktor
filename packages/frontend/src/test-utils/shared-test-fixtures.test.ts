import { describe, expect, test } from "bun:test";
import { repositoryGitProviderContextSchema } from "@openducktor/contracts";
import { createGitProviderContextFixture } from "@/test-utils/shared-test-fixtures";

describe("shared test fixtures", () => {
  test("createGitProviderContextFixture keeps capabilities valid", () => {
    const context = createGitProviderContextFixture({ supportsPullRequests: false });

    expect(context.descriptor.capabilities).toEqual({
      supportsPullRequests: false,
      supportsPullRequestReview: false,
    });
    expect(repositoryGitProviderContextSchema.parse(context)).toEqual(context);
  });
});
