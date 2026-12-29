import { describe, expect, test } from "bun:test";
import { azureDevOpsRepositorySchema, type AzureDevOpsRepository } from "@openducktor/contracts";
import { Effect } from "effect";
import type { AzureDevOpsConnectionPort } from "../../../ports/azure-devops-connection-port";
import type { GitProviderRepositoryPort } from "../../../ports/git-provider-port";
import { createAzureDevOpsHealthPort } from "./health";
import { createAzureDevOpsRestClient } from "./rest-client";
import { providerWorkspaceFixture } from "../provider-workspace.test-support";

const repository = azureDevOpsRepositorySchema.parse({
  providerId: "azure_devops",
  deployment: "services",
  serviceUrl: "https://dev.azure.com",
  organization: "example",
  project: "app",
  name: "app",
});
const repoConfig = providerWorkspaceFixture({
  git: { provider: { id: "azure_devops", enabled: true, repository } },
});
const connection: Pick<AzureDevOpsConnectionPort, "getAuthorization" | "getState"> = {
  getAuthorization: () => Effect.succeed({ headerValue: "Bearer secret", account: "user" }),
  getState: () => Effect.succeed({ status: "connected", account: "user" }),
};
const repositoryPort: GitProviderRepositoryPort<AzureDevOpsRepository> = {
  detectRepository: () => Effect.die("unexpected repository detection"),
  getRepository: () => Effect.die("unexpected repository read"),
  getMapping: () => Effect.die("unexpected repository mapping"),
};

describe("Azure DevOps health", () => {
  test.each([
    [401, false],
    [403, true],
  ])("reports HTTP %p with authenticated=%p", async (status, authenticated) => {
    const client = createAzureDevOpsRestClient({
      connection,
      fetchImplementation: Object.assign(async () => new Response(null, { status }), {
        preconnect: fetch.preconnect,
      }),
    });
    const health = await Effect.runPromise(
      createAzureDevOpsHealthPort({ client, connection, repositoryPort }).getStatus(repoConfig),
    );

    expect(health.available).toBe(false);
    expect(health.authenticated).toBe(authenticated);
    expect(health.reason).toContain(`HTTP ${status}`);
  });
});
