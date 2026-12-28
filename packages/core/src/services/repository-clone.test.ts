import { expect, test } from "bun:test";
import { cloneRepositorySchema, repoGitConfigSchema } from "@openducktor/contracts";
import { cloneProtocolOf, repositoryCloneUrl, repositoryCloneUrls } from "./repository-clone";

const git = (id: string, repository: Record<string, string>) =>
  repoGitConfigSchema.parse({ provider: { id, enabled: true, repository } });
const azure = (deployment: "services" | "server", serviceUrl: string) =>
  git("azure_devops", {
    providerId: "azure_devops",
    deployment,
    serviceUrl,
    organization: "contoso",
    project: "My Shop",
    name: "web",
  });
const gitlab = (instanceUrl: string) =>
  git("gitlab", {
    providerId: "gitlab",
    instanceUrl,
    projectPath: "group/sub/demo",
  });

test.each([
  [
    git("github", { host: "github.com", owner: "acme", name: "demo" }),
    "https://github.com/acme/demo.git",
    "git@github.com:acme/demo.git",
  ],
  [
    gitlab("https://gitlab.com/"),
    "https://gitlab.com/group/sub/demo.git",
    "git@gitlab.com:group/sub/demo.git",
  ],
  // The SSH port of another instance is unknown.
  [gitlab("https://git.example/gitlab"), "https://git.example/gitlab/group/sub/demo.git", null],
  // A clone never uses unencrypted HTTP.
  [gitlab("http://git.example"), null, null],
  [
    azure("services", "https://dev.azure.com"),
    "https://dev.azure.com/contoso/My%20Shop/_git/web",
    "git@ssh.dev.azure.com:v3/contoso/My%20Shop/web",
  ],
  [
    azure("server", "https://ado.example/tfs"),
    "https://ado.example/tfs/contoso/My%20Shop/_git/web",
    null,
  ],
])("gives the HTTPS and SSH addresses of the configured repository", (config, https, ssh) => {
  const urls = repositoryCloneUrls(config);
  expect(urls).toMatchObject({ https, ssh });
  for (const protocol of ["https", "ssh"] as const) {
    const repository = repositoryCloneUrl(config, protocol);
    expect(repository?.url ?? null).toBe(urls?.[protocol] ?? null);
    if (!repository) continue;
    expect(cloneRepositorySchema.safeParse(repository).success).toBe(true);
    expect(cloneProtocolOf(repository.url)).toBe(protocol);
  }
});

test("a disabled or missing provider has no address", () => {
  expect(repositoryCloneUrls({})).toBeNull();
  const config = git("github", { host: "github.com", owner: "acme", name: "demo" });
  expect(repositoryCloneUrls({ provider: { ...config.provider!, enabled: false } })).toBeNull();
});
