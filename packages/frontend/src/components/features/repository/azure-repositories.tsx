import {
  type AzureDevOpsConnectionState,
  azureOrganizationConnectionOpenSchema,
} from "@openducktor/contracts";
import {
  type AzureConnectionSource,
  azureConnectionSources,
  azureSourceConnectionQueryOptions,
} from "@openducktor/frontend-core/queries/azure-organization";
import {
  settingsSnapshotQueryOptions,
  workspaceCatalogQueryOptions,
} from "@openducktor/frontend-core/queries/workspace";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { AzureDevOpsConnectionActions } from "@/components/features/settings/azure-devops-connection-settings";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { LoadFailure, LoadingStatus } from "./load-status";
import type { AzureOrganizationConnectionController } from "./use-azure-organization-connection";

type AzureProps = { azure: AzureOrganizationConnectionController; disabled: boolean };

const NEW_CONNECTION = "new";

const accountText = (state: Extract<AzureDevOpsConnectionState, { status: "connected" }>) =>
  state.account ?? "Personal access token";

/** Searches one organization with a connection that the user chose and allowed. */
export function AzureRepositories({
  azure,
  disabled,
  children,
}: AzureProps & { children: (connectionId: string) => ReactNode }) {
  const { connection } = azure;
  if (connection?.state.status !== "connected")
    return (
      <>
        <ChooseConnection azure={azure} disabled={disabled} />
        {azure.error && (
          <Alert variant="destructive" className="wrap-anywhere">
            {azure.error}
          </Alert>
        )}
      </>
    );
  return (
    <>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="grid min-w-0 gap-0.5">
          <span className="text-sm font-medium wrap-anywhere">{connection.organization}</span>
          <span className="text-xs text-muted-foreground wrap-anywhere">
            {accountText(connection.state)}
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label="Change Azure DevOps connection"
          disabled={disabled}
          onClick={() => void azure.discard()}
        >
          Change
        </Button>
      </div>
      {children(connection.connectionId)}
    </>
  );
}

function ChooseConnection({ azure, disabled }: AzureProps) {
  const id = useId();
  const [choice, setChoice] = useState<string | null>(null);
  const [organization, setOrganization] = useState("");
  /** A failed connection belongs to the choice that made it. */
  const change = (apply: () => void) => {
    if (azure.connection) void azure.discard();
    apply();
  };
  const newConnection = (
    <NewConnection
      azure={azure}
      disabled={disabled}
      organization={organization}
      onOrganizationChange={(next) => change(() => setOrganization(next))}
    />
  );
  const settings = useQuery(settingsSnapshotQueryOptions());
  const catalog = useQuery(workspaceCatalogQueryOptions());
  const failed = [settings, catalog].filter((query) => query.isError);
  if (azure.connection?.state.status === "pending") return newConnection;
  if (failed.length > 0)
    return (
      <LoadFailure
        message={`Azure DevOps connections could not load: ${failed[0]?.error?.message}`}
        retrying={failed.some((query) => query.isFetching)}
        onRetry={() => failed.forEach((query) => void query.refetch())}
      />
    );
  if (!settings.data || !catalog.data) return <LoadingStatus>Loading connections…</LoadingStatus>;
  const sources = azureConnectionSources(settings.data, catalog.data.openWorkspaces);
  if (sources.length === 0) return newConnection;
  const source = sources.find(({ workspaceId }) => workspaceId === choice);
  const options = [
    ...sources.map(({ workspaceId, workspaceName, repository }) => ({
      value: workspaceId,
      title: repository.organization,
      detail: `Connection of ${workspaceName}`,
    })),
    { value: NEW_CONNECTION, title: "New connection", detail: "Connect an Azure DevOps account" },
  ];
  return (
    <>
      <RadioGroup
        aria-label="Azure DevOps connection"
        className="gap-2"
        value={choice ?? ""}
        onValueChange={(next) => change(() => setChoice(next))}
        disabled={disabled || azure.opening}
      >
        {options.map(({ value, title, detail }) => (
          <Label
            key={value}
            htmlFor={`${id}-${value}`}
            className="flex min-w-0 cursor-pointer items-center gap-3 rounded-lg border border-border p-3 font-normal hover:bg-accent/50"
          >
            <RadioGroupItem id={`${id}-${value}`} value={value} />
            <span className="grid min-w-0 gap-0.5">
              <span className="text-sm font-medium wrap-anywhere">{title}</span>
              <span className="text-xs text-muted-foreground wrap-anywhere">{detail}</span>
            </span>
          </Label>
        ))}
      </RadioGroup>
      {source && (
        <SavedConnection
          key={source.workspaceId}
          source={source}
          azure={azure}
          disabled={disabled}
        />
      )}
      {choice === NEW_CONNECTION && newConnection}
    </>
  );
}

function SavedConnection({
  source,
  azure,
  disabled,
}: AzureProps & { source: AzureConnectionSource }) {
  const { workspaceId, workspaceName, repository } = source;
  const { organization } = repository;
  const { data, error, isFetching, refetch } = useQuery(azureSourceConnectionQueryOptions(source));
  if (error)
    return (
      <LoadFailure message={error.message} retrying={isFetching} onRetry={() => void refetch()} />
    );
  if (!data) return <LoadingStatus>Reading the connection…</LoadingStatus>;
  if (data.status !== "connected")
    return (
      <Alert variant="warning" className="wrap-anywhere">
        {data.status === "error"
          ? data.reason
          : `${workspaceName} is not connected to Azure DevOps. Choose another connection.`}
      </Alert>
    );
  const { opening } = azure;
  return (
    <div className="grid min-w-0 justify-items-start gap-3">
      <dl className="grid min-w-0 gap-1 text-sm">
        <Fact label="Account" value={accountText(data)} />
        <Fact label="Organization" value={organization} />
      </dl>
      <p className="text-sm text-muted-foreground wrap-anywhere">
        OpenDucktor will search the repositories of {organization} and reuse this connection for the
        new workspace. The connection of {workspaceName} stays unchanged.
      </p>
      <Button
        type="button"
        className="max-w-full aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        disabled={disabled}
        aria-disabled={opening}
        aria-busy={opening}
        onClick={() => void azure.open(organization, { kind: "workspace", workspaceId })}
      >
        {opening ? <Spinner className="size-4" /> : <Search />} Allow and search
      </Button>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 gap-2">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 font-medium wrap-anywhere">{value}</dd>
    </div>
  );
}

function NewConnection({
  azure,
  disabled,
  organization,
  onOrganizationChange,
}: AzureProps & { organization: string; onOrganizationChange: (organization: string) => void }) {
  const id = useId();
  const { connection } = azure;
  const [pat, setPat] = useState("");
  // A sign-in that waits belongs to its own organization.
  const typed = connection?.state.status === "pending" ? connection.organization : organization;
  const parsed = azureOrganizationConnectionOpenSchema.shape.organization.safeParse(typed);
  const invalid = typed.trim() !== "" && !parsed.success;
  const state = connection?.state ?? { status: "disconnected" as const };
  const pending = state.status === "pending";
  const connect = (source: Parameters<typeof azure.open>[1]) => {
    if (parsed.success) void azure.open(parsed.data, source);
  };
  return (
    <>
      <div className="grid min-w-0 gap-2">
        <Label htmlFor={id}>Organization</Label>
        <Input
          id={id}
          className="aria-invalid:border-destructive-border"
          value={typed}
          placeholder="contoso"
          autoComplete="off"
          spellCheck={false}
          disabled={disabled || azure.opening || pending}
          aria-invalid={invalid}
          aria-describedby={invalid ? `${id}-error` : undefined}
          onChange={(event) => onOrganizationChange(event.currentTarget.value)}
        />
        {invalid && (
          <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
            {parsed.error?.issues[0]?.message}
          </p>
        )}
      </div>
      {parsed.success && (
        <>
          <p className="text-sm text-muted-foreground wrap-anywhere">
            When you connect, you allow OpenDucktor to search the repositories of {parsed.data} and
            to reuse this connection for the new workspace.
          </p>
          {state.status === "error" && (
            <Alert variant="destructive" className="wrap-anywhere">
              {state.reason}
            </Alert>
          )}
          <AzureDevOpsConnectionActions
            controller={{
              draft: { deployment: "services" },
              canConnect: true,
              connectionState: state,
              httpConsentSaved: true,
              isMutatingConnection: azure.opening,
              updatesReady: true,
              pat,
              setPat,
              savePat: () => connect({ kind: "pat", pat }),
              startSignIn: () => connect({ kind: "sign_in" }),
              cancelSignIn: () => void azure.discard(),
            }}
            disabled={disabled}
          />
        </>
      )}
    </>
  );
}
