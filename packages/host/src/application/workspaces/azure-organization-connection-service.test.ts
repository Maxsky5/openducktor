import { expect, mock, test } from "bun:test";
import type { AzureDevOpsRepository, GitProviderConfig, RepoConfig } from "@openducktor/contracts";
import { Effect } from "effect";
import type { AzureOrganizationConnectionsPort } from "../../ports/azure-organization-connections-port";
import { repoConfigFixture } from "../../test-support/repo-config-fixture";
import { createAzureOrganizationConnectionService } from "./azure-organization-connection-service";

const unexpected = () => Effect.die(new Error("Unexpected call"));
const repository: AzureDevOpsRepository = {
  providerId: "azure_devops",
  deployment: "services",
  serviceUrl: "https://dev.azure.com",
  organization: "Contoso",
  project: "Desktop",
  name: "app",
};
const azure: GitProviderConfig = {
  id: "azure_devops",
  enabled: true,
  autoDetected: false,
  repository,
};

const setup = (provider: GitProviderConfig, saved: Pick<RepoConfig, "closed"> = {}) => {
  const open = mock<AzureOrganizationConnectionsPort["open"]>((organization) =>
    Effect.succeed({
      connectionId: "4b0b1d5a-1c49-4f43-9f7b-5f1d2d4f0c11",
      organization,
      state: { status: "connected", account: null },
    }),
  );
  const service = createAzureOrganizationConnectionService({
    connections: {
      open,
      get: unexpected,
      repositories: unexpected,
      claim: unexpected,
      unclaim: unexpected,
      moveTo: unexpected,
      discard: unexpected,
      discardAll: unexpected,
    },
    settings: {
      getEffectiveRepoConfig: () =>
        Effect.succeed({
          ...repoConfigFixture({ workspaceId: "repo", git: { provider } }),
          checkouts: [],
          blockedSharedSettings: null,
          ...saved,
        }),
    },
  });
  return {
    open,
    fromWorkspace: (organization: string) =>
      Effect.runPromise(
        service.open({
          organization,
          approved: true,
          source: { kind: "workspace", workspaceId: "repo" },
        }),
      ),
  };
};

test("opens the saved connection of a workspace in the same organization", async () => {
  const h = setup(azure);
  await h.fromWorkspace("contoso");
  expect(h.open).toHaveBeenCalledWith("contoso", {
    kind: "workspace",
    workspace: { workspaceId: "repo", git: { provider: azure }, repoPath: null },
  });
});

test.each([
  ["another organization", azure, {}, "fabrikam"],
  ["a closed workspace", azure, { closed: true }, "contoso"],
  ["a disabled provider", { ...azure, enabled: false }, {}, "contoso"],
  [
    "Azure DevOps Server",
    {
      ...azure,
      repository: { ...repository, deployment: "server", serviceUrl: "https://ado.example.test" },
    },
    {},
    "contoso",
  ],
  [
    "GitHub",
    {
      ...azure,
      id: "github",
      repository: { host: "github.com", owner: "contoso", name: "app" },
    },
    {},
    "contoso",
  ],
] satisfies [string, GitProviderConfig, Pick<RepoConfig, "closed">, string][])(
  "refuses the connection of %s",
  async (_name, provider, saved, organization) => {
    const h = setup(provider, saved);
    await expect(h.fromWorkspace(organization)).rejects.toThrow("Select an open workspace");
    expect(h.open).not.toHaveBeenCalled();
  },
);
