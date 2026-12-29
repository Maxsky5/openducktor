import type { CloneProtocol, CloneRepository, RepoGitConfig } from "@openducktor/contracts";
import { azureDevOpsCollectionUrl } from "./azure-devops-repository-identity";
import { isGitlabComInstance } from "./gitlab-repository-identity";

/** The credential-free addresses of a repository. Null where the configuration gives none. */
export type RepositoryCloneUrls = { readonly provider: CloneRepository["provider"] } & Readonly<
  Record<CloneProtocol, string | null>
>;

/** A clone never uses unencrypted HTTP. */
const encrypted = (url: string) => (url.startsWith("https://") ? url : null);

/** The addresses of the configured repository, as the clients show them and the server uses them. */
export const repositoryCloneUrls = (git: RepoGitConfig): RepositoryCloneUrls | null => {
  const repository = git.provider?.repository;
  if (!repository || !git.provider?.enabled) return null;
  if ("deployment" in repository) {
    const project = encodeURIComponent(repository.project);
    const name = encodeURIComponent(repository.name);
    return {
      provider: "azure_devops",
      https: encrypted(`${azureDevOpsCollectionUrl(repository)}/${project}/_git/${name}`),
      // Each Azure DevOps Server sets its own SSH port, which the configuration does not have.
      ssh:
        repository.deployment === "services"
          ? `git@ssh.dev.azure.com:v3/${encodeURIComponent(repository.organization)}/${project}/${name}`
          : null,
    };
  }
  if ("projectPath" in repository) {
    const instanceUrl = repository.instanceUrl.replace(/\/+$/u, "");
    return {
      provider: "gitlab",
      https: encrypted(`${instanceUrl}/${repository.projectPath}.git`),
      // Each other instance sets its own SSH port, which the configuration does not have.
      ssh: isGitlabComInstance(instanceUrl) ? `git@gitlab.com:${repository.projectPath}.git` : null,
    };
  }
  const { host, owner, name } = repository;
  return {
    provider: "github",
    https: `https://${host}/${owner}/${name}.git`,
    ssh: `git@${host}:${owner}/${name}.git`,
  };
};

export const repositoryCloneUrl = (
  git: RepoGitConfig,
  protocol: CloneProtocol,
): CloneRepository | null => {
  const urls = repositoryCloneUrls(git);
  const url = urls?.[protocol];
  return urls && url ? { provider: urls.provider, url } : null;
};

/** The chosen protocol, or the other one when the repository has no address for it. */
export const availableCloneProtocol = (
  urls: Readonly<Record<CloneProtocol, string | null>> | null,
  chosen: CloneProtocol,
): CloneProtocol => {
  if (!urls || urls[chosen]) return chosen;
  return urls.https ? "https" : "ssh";
};

export const cloneProtocolOf = (url: string): CloneProtocol =>
  /^https?:/iu.test(url) ? "https" : "ssh";
