import { describe, expect, mock, test } from "bun:test";
import { fireEvent, render } from "@testing-library/react";
import { createElement } from "react";
import { createShellBridgeFixture, withShellPlatform } from "@/test-utils/focused-fixture";

describe("PullRequestLink", () => {
  test("opens the pull request URL when clicked", async () => {
    const openExternalUrlMock = mock(async (_url: string) => {});
    const { PullRequestLink } = await import("./pull-request-link");
    const rendered = render(
      withShellPlatform(
        createElement(PullRequestLink, {
          pullRequest: {
            providerId: "github",
            number: 110,
            url: "https://github.com/openai/openducktor/pull/110",
            state: "open",
            createdAt: "2026-03-12T12:24:09Z",
            updatedAt: "2026-03-12T12:24:09Z",
            lastSyncedAt: undefined,
            mergedAt: undefined,
            closedAt: undefined,
          },
        }),
        createShellBridgeFixture({ bridge: { openExternalUrl: openExternalUrlMock } }),
      ),
    );

    fireEvent.click(rendered.getByRole("button"));

    expect(openExternalUrlMock).toHaveBeenCalledWith(
      "https://github.com/openai/openducktor/pull/110",
    );
    rendered.unmount();
  });
});
