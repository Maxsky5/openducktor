/* oxlint-disable anti-slop/no-chained-type-assertions, anti-slop/require-safety-comment-for-type-assertion -- Bun mock functions do not retain the full fetch signature. */
import { describe, expect, mock, test } from "bun:test";
import { azureDevOpsRepositorySchema } from "@openducktor/contracts";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import type { AzureDevOpsConnectionPort } from "../../../ports/azure-devops-connection-port";
import type { MachineGitPort } from "../../../ports/git-port";
import { AzureDevOpsProviderAdapter } from "./provider-adapter";
import { createAzureDevOpsRestClient } from "./rest-client";
import { providerWorkspaceFixture } from "../provider-workspace.test-support";
import {
  createStalledProviderResponse,
  interruptStalledRequest,
  timeoutStalledRequest,
} from "../stalled-provider-response.test-support";

const repository = azureDevOpsRepositorySchema.parse({
  providerId: "azure_devops",
  deployment: "server",
  serviceUrl: "https://ado.example.test/installation/Main%20Collection",
  organization: "DefaultCollection",
  project: "Desktop App",
  name: "app",
});
const repoConfig = providerWorkspaceFixture({
  git: { provider: { id: "azure_devops", enabled: true, repository } },
});
const connection: AzureDevOpsConnectionPort = {
  shutdown: () => Effect.void,
  getAuthorization: () => Effect.succeed({ headerValue: "Bearer secret", account: null }),
  getState: () => Effect.succeed({ status: "connected", account: null }),
  replacePat: () => Effect.void,
  startCloudSignIn: () => Effect.die("unexpected sign-in"),
  cancelCloudSignIn: () => Effect.void,
  disconnect: () => Effect.void,
  removeWorkspaceCredentials: () => Effect.void,
  removeUnusedCredentials: () => Effect.void,
};

describe("Azure DevOps REST client", () => {
  test("uses the provider adapter's network function for repository checks", async () => {
    const fetchImplementation = mock(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer secret");
      return new Response(null, { status: 401 });
    });
    const adapter = new AzureDevOpsProviderAdapter({
      connectionPort: connection,
      fetchImplementation,
      gitPort: {} as MachineGitPort,
    });

    const status = await Effect.runPromise(adapter.health().getStatus(repoConfig));

    expect(status.authenticated).toBe(false);
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
  });

  test("constructs encoded Server URLs and follows continuation tokens", async () => {
    const urls: string[] = [];
    const fetchImplementation = mock(async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      const continued = url.includes("continuationToken=next");
      return new Response(JSON.stringify({ value: continued ? [{ id: 2 }] : [{ id: 1 }] }), {
        headers: continued ? {} : { "x-ms-continuationtoken": "next" },
      });
    });
    const client = createAzureDevOpsRestClient({
      connection,
      fetchImplementation: fetchImplementation as unknown as typeof fetch,
    });
    await expect(
      Effect.runPromise(
        client.readContinuationPages(repoConfig, repository, {
          operation: "list pull requests",
          path: "git/repositories/app/pullrequests",
        }),
      ),
    ).resolves.toEqual([{ id: 1 }, { id: 2 }]);
    expect(urls[0]).toContain(
      "https://ado.example.test/installation/Main%20Collection/DefaultCollection/Desktop%20App/_apis/git/repositories/app/pullrequests",
    );
    expect(urls[1]).toContain("continuationToken=next");
  });

  test.each([
    {
      name: "the server message of a JSON error body",
      status: 401,
      body: JSON.stringify({
        $id: "1",
        customProperties: { Descriptor: null, RequestedPermissions: 0 },
        innerException: null,
        message: "Access Denied: The Personal Access Token used has expired.",
        typeKey: "AccessCheckException",
      }),
      message:
        "Azure DevOps rejected the credential (HTTP 401): Access Denied: The Personal Access Token used has expired. Sign in again or replace the PAT in the repository settings.",
      details: { status: 401, typeKey: "AccessCheckException" },
    },
    {
      name: "a plain text error body",
      status: 403,
      body: "Blocked by the proxy.",
      message:
        "Azure DevOps read repository failed with HTTP 403: Blocked by the proxy. The account lacks permission for this operation. Check repository, build, and policy access.",
      details: { status: 403 },
    },
    {
      name: "no markup of an HTML error page",
      status: 404,
      body: "<!DOCTYPE html><html><body>Not found</body></html>",
      message:
        "Azure DevOps read repository failed with HTTP 404. The repository is missing or inaccessible to this account.",
      details: { status: 404 },
    },
    {
      name: "the server message of an ASP.NET error body",
      status: 400,
      body: JSON.stringify({ Message: "The request is invalid.", typeKey: null }),
      message:
        "Azure DevOps read repository failed with HTTP 400: The request is invalid. Check the configured Azure DevOps address and Server 2022 compatibility.",
      details: { status: 400 },
    },
    {
      name: "an unknown JSON body, which holds the only reason",
      status: 404,
      body: JSON.stringify({ value: { Message: "No such project" } }),
      message:
        'Azure DevOps read repository failed with HTTP 404: {"value":{"Message":"No such project"}}. The repository is missing or inaccessible to this account.',
      details: { status: 404 },
    },
  ])("shows $name", async ({ status, body, message, details }) => {
    const client = createAzureDevOpsRestClient({
      connection,
      fetchImplementation: async () => new Response(body, { status }),
    });
    const error = await Effect.runPromise(
      Effect.flip(
        client.request(repoConfig, repository, {
          operation: "read repository",
          path: "git/repositories/app",
        }),
      ),
    );
    expect(error).toMatchObject({ message, details });
  });

  test("rejects redirects without forwarding authorization", async () => {
    const client = createAzureDevOpsRestClient({
      connection,
      fetchImplementation: mock(
        async () => new Response(null, { status: 302 }),
      ) as unknown as typeof fetch,
    });
    await expect(
      Effect.runPromise(
        client.request(repoConfig, repository, {
          operation: "read repository",
          path: "git/repositories/app",
        }),
      ),
    ).rejects.toThrow("unexpected redirect");
  });

  test("aborts a request that exceeds the Azure DevOps deadline", async () => {
    const started = Promise.withResolvers<AbortSignal | undefined>();
    const fetchImplementation = mock((_input: string | URL | Request, init?: RequestInit) => {
      const signal = init?.signal ?? undefined;
      started.resolve(signal);
      if (!signal) {
        return Promise.reject(new Error("Missing request abort signal"));
      }
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => reject(signal.reason ?? new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      });
    });
    const client = createAzureDevOpsRestClient({
      connection,
      fetchImplementation: fetchImplementation as unknown as typeof fetch,
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        const request = yield* Effect.forkChild(
          Effect.result(
            client.request(repoConfig, repository, {
              operation: "read repository",
              path: "git/repositories/app",
            }),
          ),
        );
        const signal = yield* Effect.promise(() => started.promise);
        expect(signal).toBeInstanceOf(AbortSignal);
        yield* TestClock.adjust("30 seconds");
        const result = yield* Fiber.join(request);
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure.message).toContain("timed out after 30 seconds");
        }
        expect(signal?.aborted).toBe(true);
      }).pipe(Effect.provide(TestClock.layer())),
    );
  });

  test.each([200, 401] as const)(
    "times out a %s response that stalls after its headers",
    async (status) => {
      const probe = createStalledProviderResponse(status);
      try {
        const client = createAzureDevOpsRestClient({
          connection,
          fetchImplementation: probe.fetch,
        });

        const result = await timeoutStalledRequest(
          probe,
          client.request(repoConfig, repository, {
            operation: "read repository",
            path: "git/repositories/app",
          }),
        );

        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure.message).toContain("timed out after 30 seconds");
        }
        await probe.responseClosed;
        const signal = await probe.requestSignal;
        expect(signal).toBeInstanceOf(AbortSignal);
        expect(signal?.aborted).toBe(true);
      } finally {
        await probe.close();
      }
    },
  );

  test("aborts a stalled response body when the request is interrupted", async () => {
    const probe = createStalledProviderResponse();
    try {
      const client = createAzureDevOpsRestClient({
        connection,
        fetchImplementation: probe.fetch,
      });

      await interruptStalledRequest(
        probe,
        client.request(repoConfig, repository, {
          operation: "read repository",
          path: "git/repositories/app",
        }),
      );

      await probe.responseClosed;
      const signal = await probe.requestSignal;
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(true);
    } finally {
      await probe.close();
    }
  });
});
