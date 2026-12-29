import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { type AuthenticationResult, PublicClientApplication } from "@azure/msal-node";
import { type AzureDevOpsRepository, type HostEventPayload } from "@openducktor/contracts";
import { azureDevOpsRepositoryKey } from "@openducktor/core";
import { Effect } from "effect";
import type { GitProviderWorkspace } from "../../../ports/git-provider-workspace";
import { connectionScope } from "./connection-scope";
import type { StoredConnection } from "./connection-storage";
import {
  memoryCredentialIndex,
  memoryProtectedStorage,
  sendDeviceCode,
  signInResult,
} from "./connection.test-support";
import type { AzureDevOpsCredentialScope } from "./credential-index";
import { createWorkspaceProviderSetupCredentials } from "./setup-credentials";

const run = Effect.runPromise;
const repository = (name: string, organization = "Contoso"): AzureDevOpsRepository => ({
  providerId: "azure_devops",
  deployment: "services",
  serviceUrl: "https://dev.azure.com",
  organization,
  project: "Desktop App",
  name,
});
const workspace = (
  workspaceId: string,
  configured: AzureDevOpsRepository,
): GitProviderWorkspace => ({
  workspaceId,
  repoPath: `/${workspaceId}`,
  git: {
    provider: { id: "azure_devops", enabled: true, autoDetected: false, repository: configured },
  },
});
const cloneOf = (name: string, organization = "Contoso") => ({
  provider: "azure_devops" as const,
  url: `https://dev.azure.com/${organization}/Desktop%20App/_git/${name}`,
});
const listedRepository = (name: string, isDisabled = false) => ({
  name,
  isDisabled,
  project: { name: "Desktop App" },
  remoteUrl: `https://Contoso@dev.azure.com/Contoso/Desktop%20App/_git/${name}`,
  sshUrl: `git@ssh.dev.azure.com:v3/Contoso/Desktop%20App/${name}`,
});
const cachedAccount = (id: string) => ({
  [`${id}-login.windows.net-tenant`]: {
    home_account_id: id,
    environment: "login.windows.net",
    realm: "tenant",
    local_account_id: id,
    username: `${id}@example.test`,
    authority_type: "MSSTS",
  },
});
const cachedToken = (id: string) => ({
  [`${id}-login.windows.net-refreshtoken-client--`]: {
    home_account_id: id,
    environment: "login.windows.net",
    credential_type: "RefreshToken",
    client_id: "client",
    secret: `refresh-${id}`,
  },
});

const source = workspace("source", repository("source"));
const sourceScope = connectionScope(source, repository("source"));
const setup = workspace("setup", repository("app"));
const created = workspace("created", repository("app"));
const createdScope = connectionScope(created, repository("app"));

function harness() {
  const records = new Map<string, string>();
  const scopes = new Map<string, AzureDevOpsCredentialScope>();
  const requests: { url: string; authorization: string | null }[] = [];
  const events: HostEventPayload<"openducktor://azure-devops-connection-updated">[] = [];
  let folders: string[] = [];
  let respond = () =>
    Response.json({ value: [listedRepository("app"), listedRepository("old", true)] });
  const credentials = createWorkspaceProviderSetupCredentials({
    clientId: "client",
    credentialIndex: memoryCredentialIndex(scopes),
    protectedStorage: memoryProtectedStorage(records),
    readOnlineFolders: () => Effect.succeed(folders),
    fetchImplementation: async (input, init) => {
      requests.push({
        url: String(input),
        authorization: new Headers(init?.headers).get("Authorization"),
      });
      return respond();
    },
    publishConnectionState: () => {
      throw new Error("An organization connection sent a workspace setup event.");
    },
    publishOrganizationConnectionState: (event) => events.push(event),
  });
  const saveSource = (record: StoredConnection, scope = sourceScope) => {
    records.set(`${scope}:connection`, JSON.stringify(record));
    scopes.set(scope, { scope, deployment: "services" });
  };
  return {
    credentials,
    connections: credentials.organizationConnections,
    records,
    scopes,
    requests,
    events,
    saveSource,
    respond: (next: typeof respond) => {
      respond = next;
    },
    setOnlineFolders: (next: string[]) => {
      folders = next;
    },
  };
}

const openPat = (h: ReturnType<typeof harness>) =>
  run(h.connections.open("Contoso", { kind: "pat", pat: "secret" }));
const fromSource = {
  kind: "workspace" as const,
  workspace: { ...source, repoPath: null },
};

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});
const mockTokenRenewal = () =>
  spies.push(
    spyOn(PublicClientApplication.prototype, "acquireTokenSilent").mockImplementation(
      async ({ account }) => signInResult(account.homeAccountId),
    ),
  );

describe("Azure DevOps organization connections", () => {
  test("searches with a new PAT and saves it only for the created workspace", async () => {
    const h = harness();
    const opened = await openPat(h);
    expect(opened).toMatchObject({
      organization: "Contoso",
      state: { status: "connected", account: null },
    });
    expect(JSON.stringify(opened)).not.toContain("secret");
    expect(await run(h.connections.repositories(opened.connectionId))).toEqual([
      {
        name: "Desktop App/app",
        url: "https://Contoso@dev.azure.com/Contoso/Desktop%20App/_git/app",
        sshUrl: "git@ssh.dev.azure.com:v3/Contoso/Desktop%20App/app",
      },
    ]);
    // The first search uses the reply that verified the token.
    expect(h.requests).toEqual([
      {
        url: "https://dev.azure.com/Contoso/_apis/git/repositories?api-version=7.0",
        authorization: `Basic ${btoa(":secret")}`,
      },
    ]);
    await run(h.connections.repositories(opened.connectionId));
    expect(h.requests).toHaveLength(2);

    const ssh = {
      provider: "azure_devops" as const,
      url: "git@ssh.dev.azure.com:v3/contoso/Desktop%20App/app",
    };
    expect(await run(h.connections.claim(opened.connectionId, ssh))).toBe(
      azureDevOpsRepositoryKey(repository("app")),
    );
    await run(h.connections.moveTo(opened.connectionId, setup));
    await expect(run(h.connections.get(opened.connectionId))).rejects.toThrow("no longer open");
    expect(await run(h.credentials.connection.getState(setup, repository("app")))).toEqual({
      status: "connected",
      account: null,
    });
    expect(h.records.size).toBe(0);
    await run(h.credentials.transfer(setup, created));
    await run(h.credentials.complete(setup));
    expect([...h.records]).toEqual([
      [`${createdScope}:connection`, JSON.stringify({ kind: "server_pat", pat: "secret" })],
    ]);
  });

  test("reuses the selected Microsoft account of a workspace and leaves the source unchanged", async () => {
    mockTokenRenewal();
    const h = harness();
    h.saveSource({ kind: "cloud", homeAccountId: "ada", account: "ada@example.test" });
    h.records.set(
      `${sourceScope}:msal`,
      JSON.stringify({
        Account: { ...cachedAccount("ada"), ...cachedAccount("bob") },
        IdToken: {},
        AccessToken: {},
        RefreshToken: { ...cachedToken("ada"), ...cachedToken("bob") },
        AppMetadata: {},
      }),
    );
    const before = [...h.records];
    const { connectionId, state } = await run(h.connections.open("contoso", fromSource));
    expect(state).toEqual({ status: "connected", account: "ada@example.test" });
    expect(h.requests[0]?.authorization).toBe("Bearer access-ada");
    await run(h.connections.claim(connectionId, cloneOf("app")));
    await run(h.connections.moveTo(connectionId, setup));
    await run(h.credentials.transfer(setup, created));
    await run(h.credentials.complete(setup));

    expect([...h.records].slice(0, before.length)).toEqual(before);
    expect([...h.scopes.keys()]).toEqual([sourceScope, createdScope]);
    const saved = h.records.get(`${createdScope}:msal`) ?? "";
    expect(saved).toContain("refresh-ada");
    expect(saved).not.toContain("bob");
  });

  test("never selects between several connections of the source workspace", async () => {
    const h = harness();
    h.saveSource({ kind: "server_pat", pat: "one" });
    h.saveSource(
      { kind: "server_pat", pat: "two" },
      connectionScope({ ...source, repoPath: "/other" }, repository("source")),
    );
    h.setOnlineFolders(["/source", "/other"]);
    await expect(run(h.connections.open("Contoso", fromSource))).rejects.toThrow(
      "Several Azure DevOps connections",
    );
    expect(h.requests).toEqual([]);

    // The other connection belongs to a folder that the workspace left.
    h.setOnlineFolders(["/source"]);
    await run(h.connections.open("Contoso", fromSource));
    expect(h.requests.map(({ authorization }) => authorization)).toEqual([`Basic ${btoa(":one")}`]);
  });

  test("explains a source without a connection or account", async () => {
    const h = harness();
    await expect(run(h.connections.open("Contoso", fromSource))).rejects.toThrow(
      "no saved Azure DevOps connection",
    );
    h.saveSource({ kind: "cloud", homeAccountId: "ada", account: null });
    await expect(run(h.connections.open("Contoso", fromSource))).rejects.toThrow(
      "no longer available",
    );
    expect(h.requests).toEqual([]);
  });

  test("keeps no connection when Azure DevOps rejects the PAT", async () => {
    const h = harness();
    h.respond(() => new Response("denied", { status: 401 }));
    const error = await run(
      Effect.flip(h.connections.open("Contoso", { kind: "pat", pat: "secret" })),
    );
    expect(error.message).toBe(
      "Azure DevOps rejected the credential (HTTP 401): denied. Sign in again or enter another PAT.",
    );
    expect(JSON.stringify(error)).not.toContain("secret");
    expect(h.records.size).toBe(0);
  });

  test("gives the connection to one setup and one listed repository", async () => {
    const h = harness();
    const { connectionId } = await openPat(h);
    const github = { provider: "github" as const, url: "https://github.com/contoso/app.git" };
    for (const other of [cloneOf("hidden"), cloneOf("old"), cloneOf("app", "fabrikam"), github])
      await expect(run(h.connections.claim(connectionId, other))).rejects.toThrow(
        "Select a repository from the search results",
      );
    await run(h.connections.claim(connectionId, cloneOf("app")));
    await expect(run(h.connections.claim(connectionId, cloneOf("app")))).rejects.toThrow(
      "already uses",
    );
    await expect(run(h.connections.repositories(connectionId))).rejects.toThrow("already uses");
    // A failed clone lets the user try again.
    await run(h.connections.unclaim(connectionId));
    await run(h.connections.claim(connectionId, cloneOf("app")));
  });

  test("signs in once, reports the result by attempt and discards a pending attempt", async () => {
    mockTokenRenewal();
    const completions: ((result: AuthenticationResult | null) => void)[] = [];
    spies.push(
      spyOn(PublicClientApplication.prototype, "acquireTokenByDeviceCode").mockImplementation(
        (request) => {
          sendDeviceCode(request);
          return new Promise((resolve) => completions.push(resolve));
        },
      ),
    );
    const h = harness();
    const complete = async (index: number) => {
      completions[index]?.(signInResult("ada"));
      await Bun.sleep(0);
    };

    const cancelled = await run(h.connections.open("Contoso", { kind: "sign_in" }));
    await run(h.connections.discard(cancelled.connectionId));
    await complete(0);
    expect(h.events).toEqual([]);

    const opened = await run(h.connections.open("Contoso", { kind: "sign_in" }));
    if (opened.state.status !== "pending") throw new Error("Expected a pending sign-in.");
    const { attemptId } = opened.state.deviceCode;
    await expect(run(h.connections.claim(opened.connectionId, cloneOf("app")))).rejects.toThrow(
      "Select a repository",
    );
    await complete(1);
    expect(h.events).toEqual([
      {
        workspaceId: attemptId,
        providerId: "azure_devops",
        configurationFingerprint: attemptId,
        attemptId,
        state: { status: "connected", account: "ada@example.test" },
      },
    ]);
    expect((await run(h.connections.get(opened.connectionId))).state.status).toBe("connected");
    expect(h.records.size).toBe(0);
  });

  test("discards every connection at shutdown", async () => {
    const h = harness();
    const { connectionId } = await openPat(h);
    await run(h.connections.discardAll());
    await expect(run(h.connections.repositories(connectionId))).rejects.toThrow("no longer open");
  });
});
