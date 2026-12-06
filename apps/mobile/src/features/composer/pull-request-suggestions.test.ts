import { describe, expect, test } from "bun:test";
import { pullRequestListStatus } from "./use-composer-suggestions";

describe("pullRequestListStatus", () => {
  test("hides the list while a fast read runs", () => {
    expect(pullRequestListStatus({ kind: "pending" }).visible).toBe(false);
  });

  test("tells where the repository settings are when the provider is not set up", () => {
    expect(pullRequestListStatus({ kind: "setup_required" }).notice).toBe(
      "Set up a Git provider in Settings to reference pull requests. The repository settings are in the desktop or web app.",
    );
  });

  test("asks for a host update when the host cannot search pull requests", () => {
    expect(pullRequestListStatus({ kind: "host_outdated" }).notice).toBe(
      "Update OpenDucktor on the host computer to reference pull requests.",
    );
  });

  test("offers a retry for a provider read failure", () => {
    const retry = () => {};
    expect(
      pullRequestListStatus({ kind: "read_failed", message: "Rate limit.", retry }),
    ).toMatchObject({ error: "Rate limit.", retry });
  });
});
