import { ArrowRight, RefreshCcw } from "lucide-react";
import type { ReactElement } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ToggleTabs, ToggleTabsItem } from "@/components/ui/toggle-tabs";
import { gitProviderOptions } from "../settings/git-provider-options";
import type { WorkspaceProviderSetupController } from "./use-workspace-provider-setup";
import { AzureSetupFields } from "./workspace-provider-azure-fields";
import { GithubSetupFields } from "./workspace-provider-github-fields";
import { GitlabSetupFields } from "./workspace-provider-gitlab-fields";

export type FieldProps = { provider: WorkspaceProviderSetupController; disabled: boolean };
export function WorkspaceProviderFields({
  provider,
  disabled,
  onSkip,
}: FieldProps & {
  /** Continues without a provider after a failed check. */
  onSkip?: (() => void) | undefined;
}): ReactElement {
  const locked = disabled || provider.pending !== null;
  return (
    <div className="grid min-w-0 gap-4">
      <div className="@container grid min-w-0 gap-2">
        <p className="text-sm font-medium">
          Git provider <span className="font-normal text-muted-foreground">(optional)</span>
        </p>
        <ToggleTabs
          aria-label="Git provider"
          value={provider.draft.providerId ?? "none"}
          onValueChange={(id) => provider.selectProvider(id === "none" ? null : id)}
          disabled={locked}
          className="grid h-auto w-full grid-cols-2 gap-1 @lg:grid-cols-4"
        >
          {gitProviderOptions.map(({ value, label, icon: Icon }) => (
            <ToggleTabsItem key={value} value={value} className="h-7 min-w-0 px-1">
              <Icon className="hidden size-4 @xs:block" />
              {label}
            </ToggleTabsItem>
          ))}
        </ToggleTabs>
      </div>
      <DetectionFeedback provider={provider} disabled={locked} />
      {provider.draft.providerId === "github" ? (
        <GithubSetupFields provider={provider} disabled={locked} />
      ) : null}
      {provider.draft.providerId === "gitlab" ? (
        <GitlabSetupFields provider={provider} disabled={locked} />
      ) : null}
      {provider.draft.providerId === "azure_devops" ? (
        <AzureSetupFields provider={provider} disabled={locked} />
      ) : null}
      {provider.error ? (
        <div className="grid min-w-0 gap-3">
          <Alert variant="destructive" className="wrap-anywhere">
            {provider.error}
          </Alert>
          <div className="flex flex-wrap gap-2">
            {provider.session ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={locked}
                onClick={() => void provider.recover()}
              >
                <RefreshCcw data-icon="inline-start" /> Read setup state
              </Button>
            ) : null}
            {onSkip && provider.draft.providerId ? (
              <Button type="button" size="sm" variant="outline" disabled={locked} onClick={onSkip}>
                Continue without provider <ArrowRight data-icon="inline-end" />
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function DetectionFeedback({ provider, disabled }: FieldProps): ReactElement | null {
  const message = detectionMessage(provider);
  if (!message) return null;
  return (
    <div className="flex min-h-8 min-w-0 flex-wrap items-center justify-between gap-2">
      <p
        role={provider.detectionError ? "alert" : "status"}
        className="min-w-0 flex-1 break-words text-xs leading-5 text-muted-foreground"
      >
        {message}
      </p>
      {provider.detectionProposal ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || provider.detecting}
          onClick={() => void provider.acceptDetection()}
        >
          Use detected repository
        </Button>
      ) : null}
      {!provider.draft.providerId ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={disabled || provider.detecting}
          onClick={() => void provider.retryDetection()}
        >
          {provider.detecting ? (
            <Spinner className="size-3.5" />
          ) : (
            <RefreshCcw className="size-3.5" />
          )}
          Retry detection
        </Button>
      ) : null}
    </div>
  );
}

/** A repository without a supported remote is normal, so it shows no message. */
function detectionMessage(provider: FieldProps["provider"]): string | null {
  const repository = provider.detection?.candidates[0]?.config.repository;
  let identity: string | null = null;
  if (repository) {
    if ("deployment" in repository)
      identity = `${repository.organization}/${repository.project}/${repository.name}`;
    else if ("instanceUrl" in repository) identity = `GitLab project ${repository.projectPath}`;
    else identity = `${repository.host}/${repository.owner}/${repository.name}`;
  }
  let message: string | null = null;
  if (provider.detectionError)
    message = `${provider.detectionError} Retry detection or enter details manually.`;
  else if (provider.detection?.outcome === "ambiguous")
    message =
      "Remotes point to different repositories. Choose the provider and enter the intended repository.";
  else if (provider.detectionProposal && identity)
    message = `Detected ${identity}. Your edits remain in the form.`;
  return message;
}
