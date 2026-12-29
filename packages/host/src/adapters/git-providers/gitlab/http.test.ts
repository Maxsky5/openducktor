import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  createStalledProviderResponse,
  interruptStalledRequest,
  timeoutStalledRequest,
} from "../stalled-provider-response.test-support";
import { createGitlabHttp, gitlabProblemOf } from "./http";

const request = {
  operation: "read user",
  instanceUrl: "https://gitlab.example.com",
  path: "/api/v4/user",
};

describe("GitLab HTTP", () => {
  test("times out send when the response stalls after its headers", async () => {
    const probe = createStalledProviderResponse();
    try {
      const http = createGitlabHttp(probe.fetch);
      const result = await timeoutStalledRequest(probe, http.send(request));

      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure.message).toContain("did not answer within 30 seconds");
        expect(gitlabProblemOf(result.failure)?.problem).toBe("instance_unreachable");
      }
      await probe.responseClosed;
      const signal = await probe.requestSignal;
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(true);
    } finally {
      await probe.close();
    }
  });

  test("aborts a stalled response body when the request is interrupted", async () => {
    const probe = createStalledProviderResponse();
    try {
      const http = createGitlabHttp(probe.fetch);

      await interruptStalledRequest(probe, http.send(request));

      await probe.responseClosed;
      const signal = await probe.requestSignal;
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(true);
    } finally {
      await probe.close();
    }
  });

  test("names the missing scope of a token", async () => {
    const http = createGitlabHttp(async () =>
      Response.json({ error: "insufficient_scope" }, { status: 403 }),
    );
    const failure = await Effect.runPromise(Effect.flip(http.send(request)));
    expect(gitlabProblemOf(failure)?.problem).toBe("missing_scope");
  });

  test.each([
    {
      name: "a message in a long JSON body",
      body: JSON.stringify({ message: "Title is too long.", trace: "x".repeat(2_000) }),
      detail: "HTTP 422: Title is too long",
    },
    {
      name: "the messages of each field",
      body: JSON.stringify({ message: { title: ["is too long"], base: ["is locked", "is old"] } }),
      detail: "HTTP 422: title is too long; base is locked, is old",
    },
    {
      name: "a list of messages",
      body: JSON.stringify({ message: ["Another open merge request exists"] }),
      detail: "HTTP 422: Another open merge request exists",
    },
    {
      name: "an OAuth error",
      body: JSON.stringify({ error: "invalid_grant", error_description: "The grant expired" }),
      detail: "HTTP 422: The grant expired",
    },
    { name: "a plain text body", body: "Busy", detail: "HTTP 422: Busy" },
    { name: "no HTML page", body: "<html><body>Proxy</body></html>", detail: "HTTP 422" },
    {
      name: "an unknown JSON body, which holds the only reason",
      body: JSON.stringify({ reason: "Quota exceeded" }),
      detail: 'HTTP 422: {"reason":"Quota exceeded"}',
    },
    {
      name: "a message beside a field of an unknown type",
      body: JSON.stringify({ message: "Title is taken", error: 42 }),
      detail: "HTTP 422: Title is taken",
    },
  ])("shows $name", async ({ body, detail }) => {
    const http = createGitlabHttp(async () => new Response(body, { status: 422 }));
    const failure = await Effect.runPromise(Effect.flip(http.send(request)));
    expect(failure.message).toStartWith(`GitLab answered read user with ${detail}. Retry.`);
  });
});
