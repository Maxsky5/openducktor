import type { CloneRepository, RepoGitConfig } from "@openducktor/contracts";
import { azureDevOpsCollectionUrl } from "./azure-devops-repository-identity";

/** Show the same credential-free address that the runner will pass to Git. */
export const repositoryCloneUrl = (git: RepoGitConfig): CloneRepository | null => {
  const repository = git.provider?.repository;
  if (!repository || !git.provider?.enabled) return null;
  if ("deployment" in repository)
    return {
      provider: "azure_devops",
      url: `${azureDevOpsCollectionUrl(repository)}/${encodeURIComponent(repository.project)}/_git/${encodeURIComponent(repository.name)}`,
    };
  if ("projectPath" in repository)
    return {
      provider: "gitlab",
      url: `${repository.instanceUrl.replace(/\/+$/u, "")}/${repository.projectPath}.git`,
    };
  return {
    provider: "github",
    url: `https://${repository.host}/${repository.owner}/${repository.name}.git`,
  };
};
