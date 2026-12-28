import { describe, expect, mock, test } from "bun:test";
import type { AzureDevOpsRepository } from "@openducktor/contracts";
import type { AuthenticationResult } from "@azure/msal-node";
import { connectionScope } from "./connection-scope";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import type { AzureDevOpsCredentialScope } from "./credential-index";
import { createAzureDevOpsConnectionAdapter } from "./connection";
import {
  memoryCredentialIndex,
  memoryProtectedStorage,
  sendDeviceCode,
  signInResult,
} from "./connection.test-support";
import { providerWorkspaceFixture } from "../provider-workspace.test-support";
import type { GitProviderFetch } from "../git-provider-fetch";
import {
  createStalledProviderResponse,
  timeoutStalledRequest,
} from "../stalled-provider-response.test-support";

const run = Effect.runPromise;
const repository: AzureDevOpsRepository = {
  providerId: "azure_devops",
  deployment: "server",
  serviceUrl: "https://ado.example.test/installation",
  organization: "DefaultCollection",
  project: "Desktop",
  name: "app",
};
const repoConfig = providerWorkspaceFixture({
  git: { provider: { id: "azure_devops", enabled: true, repository } },
});
const cloudRepository: AzureDevOpsRepository = {
  ...repository,
  deployment: "services",
  serviceUrl: "https://dev.azure.com",
  organization: "OpenDucktor",
};
const cloudRepoConfig = providerWorkspaceFixture({
  git: { provider: { id: "azure_devops", enabled: true, repository: cloudRepository } },
});
const repositoryResponse = (configured: AzureDevOpsRepository = repository) =>
  Response.json({
    id: "repository-1",
    name: configured.name,
    project: { id: "project-1", name: configured.project },
  });
const basic = (pat: string) => `Basic ${btoa(`:${pat}`)}`;

type AdapterInput = Parameters<typeof createAzureDevOpsConnectionAdapter>[0];
const createConnection = (input: Partial<AdapterInput> = {}) =>
  createAzureDevOpsConnectionAdapter({
    clientId: undefined,
    credentialIndex: memoryCredentialIndex(),
    protectedStorage: memoryProtectedStorage(),
    readOnlineFolders: () => Effect.succeed([]),
    fetchImplementation: async () => repositoryResponse(),
    ...input,
  });
const signInClient =
  (
    complete: () => Promise<AuthenticationResult | null>,
  ): NonNullable<AdapterInput["publicClientFactory"]> =>
  () =>
    Effect.succeed({
      getAllAccounts: async () => [],
      acquireTokenSilent: async () => Promise.reject(new Error("unexpected token renewal")),
      acquireTokenByDeviceCode: async (request) => {
        sendDeviceCode(request);
        return complete();
      },
    });

describe("Azure DevOps connection", () => {
  test("keeps checkout connections separate and ignores other scopes in server reads", async () => {
    const first = { ...cloudRepoConfig, repoPath: "/first" };
    const second = { ...cloudRepoConfig, repoPath: "/second" };
    const server = { ...cloudRepoConfig, repoPath: null };
    const otherProject = connectionScope(first, { ...cloudRepository, project: "Other" });
    const records = new Map([
      [`${otherProject}:connection`, JSON.stringify({ kind: "server_pat", pat: "other" })],
    ]);
    const scopes = new Map<string, AzureDevOpsCredentialScope>([
      [otherProject, { scope: otherProject, deployment: "services" }],
    ]);
    let folders: string[] = [];
    const readOnlineFolders = mock(() => Effect.succeed(folders));
    const connection = createConnection({
      clientId: "client-id",
      credentialIndex: memoryCredentialIndex(scopes),
      protectedStorage: memoryProtectedStorage(records),
      readOnlineFolders,
      publicClientFactory: signInClient(() => new Promise(() => {})),
    });
    const header = async (config: typeof first | typeof server) =>
      (await run(connection.getAuthorization(config, cloudRepository))).headerValue;
    const state = (config: typeof first | typeof server) =>
      run(connection.getState(config, cloudRepository));

    // A cancelled sign-in leaves its index entry without a saved connection.
    for (const repoPath of ["/second", "/third"]) {
      const config = { ...cloudRepoConfig, repoPath };
      const { attemptId } = await run(connection.startCloudSignIn(config, cloudRepository));
      await run(connection.cancelCloudSignIn(attemptId));
    }
    expect(scopes.size).toBe(3);
    expect(await state(server)).toEqual({ status: "disconnected" });

    await run(connection.replacePat(first, cloudRepository, "one"));
    expect(await header(server)).toBe(basic("one"));
    expect(await state(second)).toEqual({ status: "disconnected" });

    // One connection needs no runner.
    expect(readOnlineFolders).not.toHaveBeenCalled();

    await run(connection.replacePat(second, cloudRepository, "two"));
    await expect(header(server)).rejects.toThrow("Several Azure DevOps connections");
    folders = ["/third", "/second"];
    expect(await header(server)).toBe(basic("two"));
    folders = ["/first", "/second"];
    expect(await header(server)).toBe(basic("one"));

    // A repeated disconnect removes only the connection of its own checkout.
    await run(connection.disconnect(second, cloudRepository));
    await run(connection.disconnect(second, cloudRepository));
    expect(await state(second)).toEqual({ status: "disconnected" });
    await expect(header(second)).rejects.toThrow("Sign in with a work or school account");
    expect(await header(first)).toBe(basic("one"));
  });

  test("does not index a PAT when secure storage cannot open", async () => {
    const scopes = new Map<string, AzureDevOpsCredentialScope>();
    const open = mock(() => Effect.die("Secure storage is unavailable"));
    const connection = createConnection({
      credentialIndex: memoryCredentialIndex(scopes),
      protectedStorage: { ...memoryProtectedStorage(), open },
    });

    await expect(run(connection.replacePat(repoConfig, repository, "secret"))).rejects.toThrow();
    expect(scopes.size).toBe(0);
    await run(connection.removeWorkspaceCredentials({ ...repoConfig, git: {} }, []));
    expect(open).toHaveBeenCalledTimes(1);
  });

  test("reads and removes a workspace without a credential without opening protected storage", async () => {
    const connection = createConnection({
      protectedStorage: {
        ...memoryProtectedStorage(),
        open: () => Effect.die("Unexpected protected storage open"),
      },
    });

    expect(await run(connection.getState(repoConfig, repository))).toEqual({
      status: "disconnected",
    });
    await expect(run(connection.getAuthorization(repoConfig, repository))).rejects.toThrow(
      "requires a personal access token",
    );
    await run(connection.removeWorkspaceCredentials({ ...repoConfig, git: {} }, []));
  });

  test("rejects a mixed-case HTTP Server address before sending the PAT", async () => {
    const httpRepository = { ...repository, serviceUrl: "HTTP://ADO.Example.test/installation" };
    const httpRepoConfig = providerWorkspaceFixture({
      ...repoConfig,
      git: { provider: { id: "azure_devops", enabled: true, repository: httpRepository } },
    });
    const fetchImplementation = mock(async () => repositoryResponse());
    const connection = createConnection({ fetchImplementation });

    await expect(
      run(connection.replacePat(httpRepoConfig, httpRepository, "secret")),
    ).rejects.toThrow("Confirm the unencrypted Azure DevOps Server connection");
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  test("keeps the working PAT when replacement validation fails", async () => {
    const connection = createConnection({
      fetchImplementation: async (_input, init) =>
        new Headers(init?.headers).get("Authorization") === basic("working")
          ? repositoryResponse()
          : Response.json({ message: "Access Denied: The token has expired." }, { status: 401 }),
    });

    await run(connection.replacePat(repoConfig, repository, "working"));
    await expect(run(connection.replacePat(repoConfig, repository, "rejected"))).rejects.toThrow(
      "HTTP 401: Access Denied: The token has expired. The prior connection remains active.",
    );
    expect(await run(connection.getAuthorization(repoConfig, repository))).toEqual({
      headerValue: basic("working"),
      account: null,
    });
  });

  test("removes an indexed PAT after the workspace changes provider", async () => {
    const scopes = new Map<string, AzureDevOpsCredentialScope>();
    const connection = createConnection({ credentialIndex: memoryCredentialIndex(scopes) });

    await run(connection.replacePat(repoConfig, repository, "secret"));
    await run(connection.removeWorkspaceCredentials({ ...repoConfig, git: {} }, []));

    expect(await run(connection.getState(repoConfig, repository))).toEqual({
      status: "disconnected",
    });
    expect(scopes.size).toBe(0);
  });

  test("removes each checkout credential once when the credential index is empty", async () => {
    const deleted: string[] = [];
    const connection = createConnection({
      protectedStorage: {
        ...memoryProtectedStorage(),
        open: (scope, record) =>
          Effect.succeed({
            save: async () => undefined,
            load: async () => null,
            delete: async () => {
              deleted.push(`${scope}:${record}`);
              return true;
            },
          }),
      },
    });

    await run(
      connection.removeWorkspaceCredentials(repoConfig, [
        repoConfig.repoPath,
        "/second",
        repoConfig.repoPath,
      ]),
    );

    const legacyRepositoryKey =
      "azure_devops::server::https://ado.example.test/installation::DefaultCollection::Desktop::app";
    expect(deleted.toSorted()).toEqual([
      `repo\n/repo\n${legacyRepositoryKey}:connection`,
      `repo\n/second\n${legacyRepositoryKey}:connection`,
    ]);
  });

  test.each([
    ["a generic success page", () => new Response("OK", { status: 200 })],
    ["another repository", () => repositoryResponse({ ...repository, name: "other" })],
  ])("does not save a PAT when Azure returns %s", async (_description, respond) => {
    const records = new Map<string, string>();
    const connection = createConnection({
      protectedStorage: memoryProtectedStorage(records),
      fetchImplementation: async () => respond(),
    });

    await expect(run(connection.replacePat(repoConfig, repository, "secret"))).rejects.toThrow();
    expect(records.size).toBe(0);
  });

  test("removes the connections of unused folders, and of every folder with the workspace", async () => {
    const at = (repoPath: string) => ({ ...cloudRepoConfig, repoPath });
    const other = { ...cloudRepository, project: "Other" };
    const scopes = new Map<string, AzureDevOpsCredentialScope>();
    const records = new Map<string, string>();
    const connection = createConnection({
      credentialIndex: memoryCredentialIndex(scopes),
      protectedStorage: memoryProtectedStorage(records),
      fetchImplementation: async (input) =>
        repositoryResponse(String(input).includes("/Other/") ? other : cloudRepository),
    });
    await run(connection.replacePat(at("/old"), cloudRepository, "old"));
    await run(connection.replacePat(at("/old"), other, "old-project"));
    await run(connection.replacePat(at("/old-2"), cloudRepository, "neighbor"));
    await run(connection.replacePat(at("/new"), cloudRepository, "new"));

    await run(connection.removeUnusedCredentials(cloudRepoConfig, ["/old-2", "/new"], "/old"));
    const left = [at("/old-2"), at("/new")].map((config) =>
      connectionScope(config, cloudRepository),
    );
    expect([...scopes.keys()]).toEqual(left);
    expect([...records.keys()]).toEqual(left.map((scope) => `${scope}:connection`));

    // No runner reports a folder, such as after a move.
    await run(connection.removeWorkspaceCredentials(cloudRepoConfig, []));
    expect(scopes.size).toBe(0);
    expect(records.size).toBe(0);
  });

  test("uses a PAT for Azure DevOps Services without a Microsoft client ID", async () => {
    const sent: (string | null)[] = [];
    const connection = createConnection({
      fetchImplementation: async (_input, init) => {
        sent.push(new Headers(init?.headers).get("Authorization"));
        return repositoryResponse(cloudRepository);
      },
    });

    await run(connection.replacePat(cloudRepoConfig, cloudRepository, "secret"));

    expect(await run(connection.getAuthorization(cloudRepoConfig, cloudRepository))).toEqual({
      headerValue: basic("secret"),
      account: null,
    });
    expect(await run(connection.getState(cloudRepoConfig, cloudRepository))).toEqual({
      status: "connected",
      account: null,
    });
    expect(sent).toEqual([basic("secret")]);
  });

  test("aborts PAT validation that exceeds the Azure DevOps deadline", async () => {
    const started = Promise.withResolvers<AbortSignal | undefined>();
    const connection = createConnection({
      fetchImplementation: (_input, init) => {
        const signal = init?.signal ?? undefined;
        started.resolve(signal);
        return new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
    });

    await run(
      Effect.gen(function* () {
        const replacement = yield* Effect.forkChild(
          Effect.flip(connection.replacePat(repoConfig, repository, "secret")),
        );
        const signal = yield* Effect.promise(() => started.promise);
        yield* TestClock.adjust("30 seconds");
        expect((yield* Fiber.join(replacement)).message).toContain("timed out after 30 seconds");
        expect(signal?.aborted).toBe(true);
      }).pipe(Effect.provide(TestClock.layer())),
    );
  });

  test("keeps the working PAT when replacement validation stalls after its headers", async () => {
    let activeFetch: GitProviderFetch = async () => repositoryResponse();
    const connection = createConnection({
      fetchImplementation: (input, init) => activeFetch(input, init),
    });
    const header = async () =>
      (await run(connection.getAuthorization(repoConfig, repository))).headerValue;
    await run(connection.replacePat(repoConfig, repository, "working"));

    const probe = createStalledProviderResponse();
    try {
      activeFetch = probe.fetch;
      const replacement = await timeoutStalledRequest(
        probe,
        connection.replacePat(repoConfig, repository, "stalled"),
      );

      expect(replacement._tag).toBe("Failure");
      if (replacement._tag === "Failure") {
        expect(replacement.failure.message).toContain("timed out after 30 seconds");
        expect(replacement.failure.message).toContain("prior connection remains active");
      }
      await probe.responseClosed;
      expect((await probe.requestSignal)?.aborted).toBe(true);
    } finally {
      await probe.close();
    }
    expect(await header()).toBe(basic("working"));

    activeFetch = async () => repositoryResponse();
    await run(connection.replacePat(repoConfig, repository, "replacement"));
    expect(await header()).toBe(basic("replacement"));
  });

  test.each(["cancellation", "host shutdown"])(
    "does not save or publish a cloud sign-in that completed after %s",
    async (stop) => {
      const records = new Map<string, string>();
      const token = Promise.withResolvers<AuthenticationResult | null>();
      const events: unknown[] = [];
      const connection = createConnection({
        clientId: "client-id",
        protectedStorage: memoryProtectedStorage(records),
        publishConnectionState: (event) => events.push(event),
        publicClientFactory: signInClient(() => token.promise),
      });

      const { attemptId } = await run(
        connection.startCloudSignIn(cloudRepoConfig, cloudRepository),
      );
      await run(
        stop === "cancellation" ? connection.cancelCloudSignIn(attemptId) : connection.shutdown(),
      );
      token.resolve(signInResult("ada"));
      await Bun.sleep(0);

      expect(await run(connection.getState(cloudRepoConfig, cloudRepository))).toEqual({
        status: "disconnected",
      });
      expect(records.size).toBe(0);
      expect(events).toEqual([]);
    },
  );

  test("clears a failed Microsoft sign-in after a valid cloud PAT is saved", async () => {
    const failure = Promise.withResolvers<void>();
    const connection = createConnection({
      clientId: "client-id",
      publishConnectionState: () => failure.resolve(),
      publicClientFactory: signInClient(async () => {
        throw new Error("sign-in denied");
      }),
    });

    await run(connection.startCloudSignIn(cloudRepoConfig, cloudRepository));
    await failure.promise;
    expect(await run(connection.getState(cloudRepoConfig, cloudRepository))).toMatchObject({
      status: "error",
    });
    await run(connection.replacePat(cloudRepoConfig, cloudRepository, "secret"));

    expect(await run(connection.getState(cloudRepoConfig, cloudRepository))).toEqual({
      status: "connected",
      account: null,
    });
  });

  test("does not restore a PAT replacement that was in flight when disconnect started", async () => {
    const records = new Map<string, string>();
    const started = Promise.withResolvers<void>();
    const validation = Promise.withResolvers<Response>();
    const connection = createConnection({
      protectedStorage: memoryProtectedStorage(records),
      fetchImplementation: () => {
        started.resolve();
        return validation.promise;
      },
    });

    const replacement = run(connection.replacePat(repoConfig, repository, "replacement"));
    await started.promise;
    const disconnect = run(connection.disconnect(repoConfig, repository));
    await Bun.sleep(0);
    validation.resolve(repositoryResponse());
    const [replacementResult, disconnectResult] = await Promise.allSettled([
      replacement,
      disconnect,
    ]);

    expect(replacementResult.status).toBe("rejected");
    expect(disconnectResult.status).toBe("fulfilled");
    expect(records.size).toBe(0);
  });

  test("does not restore an MSAL cache write that was in flight when disconnect started", async () => {
    const result = signInResult("ada");
    const scope = connectionScope(cloudRepoConfig, cloudRepository);
    const records = new Map([
      [
        `${scope}:connection`,
        JSON.stringify({ kind: "cloud", homeAccountId: "ada", account: "Ada" }),
      ],
    ]);
    const started = Promise.withResolvers<void>();
    const renewal = Promise.withResolvers<void>();
    const connection = createConnection({
      clientId: "client-id",
      protectedStorage: memoryProtectedStorage(records),
      publicClientFactory: (_clientId, storage, cacheScope) =>
        Effect.succeed({
          getAllAccounts: async () => (result.account ? [result.account] : []),
          acquireTokenByDeviceCode: async () => null,
          acquireTokenSilent: async () => {
            started.resolve();
            await renewal.promise;
            const cache = await run(storage.open(cacheScope, "msal"));
            await cache.save("late-cache");
            return result;
          },
        }),
    });

    const authorization = run(connection.getAuthorization(cloudRepoConfig, cloudRepository));
    await started.promise;
    const disconnect = run(connection.disconnect(cloudRepoConfig, cloudRepository));
    await Bun.sleep(0);
    renewal.resolve();
    const [authorizationResult, disconnectResult] = await Promise.allSettled([
      authorization,
      disconnect,
    ]);

    expect(authorizationResult.status).toBe("rejected");
    expect(disconnectResult.status).toBe("fulfilled");
    expect(records.size).toBe(0);
  });
});
