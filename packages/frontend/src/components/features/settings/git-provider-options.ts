import {
  AZURE_DEVOPS_PROVIDER_DESCRIPTOR,
  GITHUB_PROVIDER_DESCRIPTOR,
  GITLAB_PROVIDER_DESCRIPTOR,
} from "@openducktor/contracts";
import { CircleOff } from "lucide-react";
import type { ComponentType } from "react";
import { AzureDevOpsIcon, GithubIcon, GitlabIcon } from "./git-provider-icons";
import type { GitProviderSelection } from "./git-provider-selector";

export const gitProviderOptions = [
  {
    value: "none",
    label: "No provider",
    icon: CircleOff,
  },
  {
    value: "github",
    label: GITHUB_PROVIDER_DESCRIPTOR.label,
    icon: GithubIcon,
  },
  {
    value: "gitlab",
    label: GITLAB_PROVIDER_DESCRIPTOR.label,
    icon: GitlabIcon,
  },
  {
    value: "azure_devops",
    label: AZURE_DEVOPS_PROVIDER_DESCRIPTOR.label,
    icon: AzureDevOpsIcon,
  },
] as const satisfies ReadonlyArray<{
  value: Exclude<GitProviderSelection, "unsupported">;
  label: string;
  icon: ComponentType<{ className?: string }>;
}>;
