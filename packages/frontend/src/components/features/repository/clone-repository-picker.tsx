import {
  type CloneRepositoryEntry,
  type CloneRepositoryListInput,
  GITLAB_ACCOUNT_REFUSED_REASON,
  type GitlabAccount,
  REMOTE_CLONE_REPOSITORIES_CAPABILITY,
} from "@openducktor/contracts";
import { gitlabInstanceLabel } from "@openducktor/core";
import { HostInvokeError } from "@openducktor/host-client";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import { everyGitlabAccountQueryOptions } from "@openducktor/frontend-core/queries/gitlab";
import {
  cloneProviderOptions,
  cloneRepositoriesQueryOptions,
} from "@openducktor/frontend-core/workspaces/checkout-setup";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderGit2, KeyRound, Link2, LogIn, Plus, RefreshCw, Search } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { gitProviderOptions } from "@/components/features/settings/git-provider-options";
import { GitlabAccountPanel } from "@/components/features/settings/gitlab-account-panel";
import {
  changeGitlabInstance,
  gitlabDraftFromConfig,
  gitlabHttpInstanceUrl,
} from "@/components/features/settings/gitlab-provider-model";
import { useGitlabAccountController } from "@/components/features/settings/use-gitlab-account-controller";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ToggleTabs, ToggleTabsItem } from "@/components/ui/toggle-tabs";
import { cn } from "@/lib/utils";
import { AzureRepositories } from "./azure-repositories";
import { LoadFailure } from "./load-status";
import type { CloneRepositoryController } from "./use-clone-repository";

type PickerProps = { controller: CloneRepositoryController };

export function CloneRepositoryPicker({
  controller,
  children,
}: PickerProps & { children: ReactNode }) {
  const available = useHostCapability(REMOTE_CLONE_REPOSITORIES_CAPABILITY);
  const { browse, locked, origin } = controller;
  usePrefetchedRepositories(available);
  if (!available)
    return (
      <>
        <CloneUrl controller={controller} />
        {children}
      </>
    );
  return (
    <div className="grid min-w-0 gap-4 @2xl/clone:grid-cols-[11rem_minmax(0,1fr)] @2xl/clone:gap-6">
      <div
        role="group"
        aria-label="Find a repository"
        className="grid min-w-0 grid-cols-2 content-start gap-1 @xl/clone:grid-cols-4 @2xl/clone:grid-cols-1"
      >
        {gitProviderOptions.map(({ value, label, icon }) => {
          const key = value === "none" ? "url" : value;
          const Icon = value === "none" ? Link2 : icon;
          return (
            <Button
              key={key}
              type="button"
              className="min-w-0 gap-2 px-2 @max-sm/clone:text-xs @2xl/clone:justify-start @2xl/clone:px-2.5"
              variant={origin === key ? "accent" : "ghost"}
              disabled={locked}
              aria-pressed={origin === key}
              onClick={() => {
                if (key !== origin) browse(key);
              }}
            >
              <Icon className="size-4 @max-xs/clone:hidden" /> {key === "url" ? "Paste URL" : label}
            </Button>
          );
        })}
      </div>
      <div className="grid min-w-0 grid-cols-1 content-start gap-4 @2xl/clone:border-l @2xl/clone:border-border @2xl/clone:pl-6">
        {origin === "url" ? (
          <CloneUrl controller={controller} />
        ) : controller.entry ? (
          <SelectedRepository controller={controller} entry={controller.entry} />
        ) : origin === "gitlab" ? (
          <GitlabRepositories controller={controller} />
        ) : origin === "azure_devops" ? (
          <AzureRepositories azure={controller.azure} disabled={locked}>
            {(connectionId) => (
              <Repositories
                key={connectionId}
                input={{ provider: "azure_devops", connectionId }}
                onPick={controller.pick}
              />
            )}
          </AzureRepositories>
        ) : (
          <Repositories input={{ provider: origin }} onPick={controller.pick} />
        )}
        {(origin === "url" || controller.entry) && children}
      </div>
    </div>
  );
}

/** Reads the lists that need no question, so a provider mostly opens with its repositories. */
function usePrefetchedRepositories(available: boolean) {
  const client = useQueryClient();
  const accounts = useQuery({ ...everyGitlabAccountQueryOptions(), enabled: available });
  const gitlabAccountId = soleSearchAccount(accounts.data)?.accountId;
  useEffect(() => {
    if (available) void client.prefetchQuery(cloneRepositoriesQueryOptions({ provider: "github" }));
  }, [available, client]);
  useEffect(() => {
    if (gitlabAccountId)
      void client.prefetchQuery(
        cloneRepositoriesQueryOptions({ provider: "gitlab", accountId: gitlabAccountId }),
      );
  }, [client, gitlabAccountId]);
}

function CloneUrl({ controller }: PickerProps) {
  const id = useId();
  return (
    <div
      className={
        controller.showProvider
          ? "grid min-w-0 gap-4 @xl/clone:grid-cols-[10rem_minmax(0,1fr)]"
          : "min-w-0"
      }
    >
      {controller.showProvider && (
        <div className="grid min-w-0 content-start gap-2">
          <span id={`${id}-provider`} className="text-sm font-medium">
            Git provider
          </span>
          <Combobox
            triggerAriaLabelledBy={`${id}-provider`}
            value={controller.provider}
            onValueChange={controller.setProvider}
            options={cloneProviderOptions}
            placeholder="Select"
            searchable={false}
            disabled={controller.locked}
          />
        </div>
      )}
      <div className="grid min-w-0 content-start gap-2">
        <Label htmlFor={id}>Git URL</Label>
        <Input
          id={id}
          className="font-mono aria-invalid:border-destructive-border"
          value={controller.url}
          placeholder="HTTPS or SSH URL"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            const { value } = event.currentTarget;
            controller.setUrl(value);
            const { nativeEvent } = event;
            if ("inputType" in nativeEvent && nativeEvent.inputType === "insertFromPaste")
              controller.finishUrl(value);
          }}
          onBlur={(event) => controller.finishUrl(event.currentTarget.value)}
          aria-invalid={controller.invalidUrl}
          aria-describedby={controller.invalidUrl ? `${id}-error` : undefined}
        />
        {controller.invalidUrl && (
          <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
            Use an HTTPS or SSH URL without credentials, a query, or a fragment.
          </p>
        )}
      </div>
    </div>
  );
}

/** The address that Git gets, with the choice between HTTPS and SSH. */
export function RepositoryAddress({ controller }: PickerProps) {
  const { protocol } = controller;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-3">
      {protocol && (
        <ToggleTabs
          aria-label="Clone protocol"
          value={protocol}
          onValueChange={controller.setProtocol}
          disabled={controller.locked}
        >
          <ToggleTabsItem value="https">HTTPS</ToggleTabsItem>
          <ToggleTabsItem value="ssh">SSH</ToggleTabsItem>
        </ToggleTabs>
      )}
      <code className="min-w-0 break-all text-xs text-muted-foreground">{controller.url}</code>
    </div>
  );
}

function SelectedRepository({ controller, entry }: PickerProps & { entry: CloneRepositoryEntry }) {
  return (
    <>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <FolderGit2 className="size-4 shrink-0 text-muted-foreground" />
          <span className="wrap-anywhere" title={entry.name}>
            {entry.name}
          </span>
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => controller.browse(controller.origin)}
        >
          <Search /> Change
        </Button>
      </div>
      <RepositoryAddress controller={controller} />
    </>
  );
}

const usesHttp = (account: GitlabAccount) => account.instanceUrl.startsWith("http://");
/** The account that a search uses without a question. */
const soleSearchAccount = (accounts: GitlabAccount[] | undefined) => {
  const [account, ...others] = (accounts ?? []).filter((row) => !usesHttp(row));
  return others.length === 0 ? account : undefined;
};
const accountLabel = ({ username, instanceUrl }: GitlabAccount) =>
  `@${username} · ${gitlabInstanceLabel(instanceUrl)}`;
const HTTP_SEARCH_MESSAGE =
  "Search needs HTTPS. Choose Paste URL and enter the SSH URL of the repository.";

/** Searches with an account that OpenDucktor saved, on any instance. */
function GitlabRepositories({ controller }: PickerProps) {
  const { gitlabAccountId, setGitlabAccountId, locked } = controller;
  const [connecting, setConnecting] = useState<"add" | "renew" | null>(null);
  const { data, error, isPending, isFetching, refetch } = useQuery(
    everyGitlabAccountQueryOptions(),
  );
  if (error)
    return (
      <LoadFailure
        message={`GitLab accounts could not load: ${error.message}`}
        retrying={isFetching}
        onRetry={() => void refetch()}
      />
    );
  const accounts = data ?? [];
  const account =
    soleSearchAccount(accounts) ??
    accounts.find((row) => row.accountId === gitlabAccountId && !usesHttp(row));
  if (!isPending && (connecting || accounts.length === 0))
    return (
      <ConnectGitlabAccount
        renews={connecting === "renew" ? account : undefined}
        disabled={locked}
        onAdded={(accountId) => {
          setGitlabAccountId(accountId);
          setConnecting(null);
        }}
        onCancel={accounts.length > 0 ? () => setConnecting(null) : undefined}
      />
    );
  return (
    <>
      <GitlabAccountField
        accounts={data}
        selectedId={account?.accountId ?? ""}
        disabled={locked}
        onSelect={setGitlabAccountId}
        onAdd={() => setConnecting("add")}
      />
      {account && (
        <Repositories
          key={account.accountId}
          input={{ provider: "gitlab", accountId: account.accountId }}
          onPick={(entry) => controller.pick(entry, account)}
          renewal={{ authKind: account.authKind, start: () => setConnecting("renew") }}
        />
      )}
    </>
  );
}

/** Search cannot use an account of an HTTP instance. `accounts` is undefined while they load. */
function GitlabAccountField({
  accounts,
  selectedId,
  disabled: locked,
  onSelect,
  onAdd,
}: {
  accounts: GitlabAccount[] | undefined;
  selectedId: string;
  disabled: boolean;
  onSelect: (accountId: string) => void;
  onAdd: () => void;
}) {
  const id = useId();
  const disabled = locked || !accounts;
  return (
    <div className="grid min-w-0 gap-2">
      <span id={`${id}-account`} className="text-sm font-medium">
        Account
      </span>
      <div className="flex min-w-0 gap-2">
        <Combobox
          triggerClassName="min-w-0 flex-1"
          triggerAriaLabelledBy={`${id}-account`}
          value={selectedId}
          onValueChange={onSelect}
          options={(accounts ?? []).map((row) => ({
            value: row.accountId,
            label: accountLabel(row),
            disabled: usesHttp(row),
          }))}
          placeholder={accounts ? "Choose an account" : "Loading accounts…"}
          searchable={false}
          wrapOptionLabels
          disabled={disabled}
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Add GitLab account"
          title="Add GitLab account"
          disabled={disabled}
          onClick={onAdd}
        >
          <Plus />
        </Button>
      </div>
      {accounts?.every(usesHttp) && (
        <p className="text-xs text-muted-foreground">{HTTP_SEARCH_MESSAGE}</p>
      )}
    </div>
  );
}

/** Connects an account, or renews its access, with the GitLab panel of Settings. */
function ConnectGitlabAccount({
  renews,
  disabled,
  onAdded,
  onCancel,
}: {
  renews: GitlabAccount | undefined;
  disabled: boolean;
  onAdded: (accountId: string) => void;
  onCancel: (() => void) | undefined;
}) {
  const id = useId();
  const [draft, setDraft] = useState(() => {
    const empty = gitlabDraftFromConfig(undefined);
    return renews ? { ...empty, instanceUrl: renews.instanceUrl } : empty;
  });
  const overHttp = gitlabHttpInstanceUrl(draft) !== null;
  const connection = useGitlabAccountController({
    draft,
    enabled: !overHttp,
    fromSavedSettings: false,
    // A new sign-in finds its account by the user. A token of another user must not replace it.
    replaceAccountId: renews?.authKind === "token" ? renews.accountId : undefined,
    onLink: (accountId) => {
      if (accountId) onAdded(accountId);
    },
  });
  let instanceError: string | null = null;
  if (overHttp) instanceError = HTTP_SEARCH_MESSAGE;
  else if (draft.instanceUrl.trim() && !connection.instanceUrl)
    instanceError = "Enter a valid GitLab instance URL.";
  // The account list already offers the saved accounts, so the panel shows only the connect form.
  const panel = {
    ...connection,
    accounts: [],
    accountsLoading: false,
    accountsError: null,
    connectMode: "closed" as const,
  };
  if (renews)
    return (
      <>
        <p className="text-sm font-medium wrap-anywhere">{accountLabel(renews)}</p>
        <GitlabAccountPanel
          controller={{
            ...panel,
            connectMode: renews.authKind === "token" ? "token" : "sign_in",
            closeConnect: onCancel ?? (() => {}),
          }}
          linkedAccountId={null}
          disabled={disabled}
          onConfirmHttp={() => {}}
        />
      </>
    );
  return (
    <>
      <div className="grid min-w-0 gap-2">
        <Label htmlFor={`${id}-instance`}>Instance URL</Label>
        <div className="flex min-w-0 gap-2">
          <Input
            id={`${id}-instance`}
            className="min-w-0 flex-1 aria-invalid:border-destructive-border"
            value={draft.instanceUrl}
            placeholder="https://gitlab.com"
            autoComplete="off"
            spellCheck={false}
            disabled={disabled || connection.isAddingToken}
            aria-invalid={instanceError !== null}
            aria-describedby={instanceError ? `${id}-instance-error` : undefined}
            onChange={(event) => {
              // A sign-in belongs to the instance that started it.
              connection.closeConnect();
              setDraft(changeGitlabInstance(draft, event.currentTarget.value));
            }}
          />
          {onCancel && (
            <Button
              type="button"
              variant="outline"
              disabled={disabled || connection.isAddingToken}
              onClick={onCancel}
            >
              Cancel
            </Button>
          )}
        </div>
        {instanceError && (
          <p id={`${id}-instance-error`} role="alert" className="text-xs text-destructive">
            {instanceError}
          </p>
        )}
      </div>
      {connection.instanceUrl && (
        <GitlabAccountPanel
          controller={panel}
          linkedAccountId={null}
          disabled={disabled}
          // Only a linked account offers this action.
          onConfirmHttp={() => {}}
        />
      )}
    </>
  );
}

const isRefusedAccount = (error: Error) =>
  error instanceof HostInvokeError && error.details?.reason === GITLAB_ACCOUNT_REFUSED_REASON;

/** The name widths of the rows that fill the list during its first read. */
const REPOSITORY_SKELETONS = ["w-44", "w-32", "w-52", "w-36", "w-48"];

function Repositories({
  input,
  onPick,
  renewal,
}: {
  input: CloneRepositoryListInput;
  onPick: (entry: CloneRepositoryEntry) => void;
  /** The way to renew the account of the list, for a read that a retry cannot fix. */
  renewal?: { authKind: GitlabAccount["authKind"]; start: () => void };
}) {
  const { data, error, isFetching, refetch } = useQuery(cloneRepositoriesQueryOptions(input));
  const failure = error && (
    <LoadFailure message={error.message} retrying={isFetching} onRetry={() => void refetch()}>
      {renewal && isRefusedAccount(error) && (
        <Button type="button" variant="outline" size="sm" onClick={renewal.start}>
          {renewal.authKind === "token" ? (
            <>
              <KeyRound /> Replace token
            </>
          ) : (
            <>
              <LogIn /> Sign in again
            </>
          )}
        </Button>
      )}
    </LoadFailure>
  );
  if (!data && failure) return failure;
  return (
    <>
      <Command className="h-auto border border-border bg-card" label="Repositories">
        <div className="relative">
          <CommandInput placeholder="Search repositories" className="pr-10" />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="absolute right-1 top-0.5 text-muted-foreground"
            aria-label="Refresh repositories"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            {isFetching ? <Spinner className="size-4" /> : <RefreshCw />}
          </Button>
        </div>
        <CommandList className={cn("h-40 p-1", !data && "overflow-hidden")} aria-busy={isFetching}>
          {data ? (
            <CommandEmpty>
              {data.length ? "No matching repositories." : "This account has no repositories."}
            </CommandEmpty>
          ) : (
            REPOSITORY_SKELETONS.map((width) => (
              <div key={width} className="flex h-8 items-center gap-2 px-2" aria-hidden="true">
                <Skeleton className="size-4 shrink-0" />
                <Skeleton className={cn("h-3", width)} />
              </div>
            ))
          )}
          {data?.map((row) => (
            <CommandItem key={row.url} value={row.name} onSelect={() => onPick(row)}>
              <FolderGit2 className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate" title={row.name}>
                {row.name}
              </span>
            </CommandItem>
          ))}
        </CommandList>
      </Command>
      {failure}
    </>
  );
}
