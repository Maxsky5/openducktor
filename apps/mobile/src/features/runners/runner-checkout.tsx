import {
  agentModelFavoriteKey,
  type WorkspaceRecord,
  type RunnerSummary,
} from "@openducktor/contracts";
import {
  useRunnerFolderSettings,
  hasRepositoryTrustSettings,
} from "@openducktor/frontend-core/queries/checkout-review";
import { repositoriesForRunner } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { repoConfigQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { useQuery } from "@tanstack/react-query";
import { Stack, useRouter } from "expo-router";
import { type PropsWithChildren, useState } from "react";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { useModelFavorites } from "@/features/model-picker/use-model-favorites";
import { WorkspaceTile } from "@/features/workspaces/workspace-tile";
import { routes } from "@/navigation/routes";
import { Button } from "@/ui/button";
import { Text } from "@/ui/text";

import { Callout } from "@/ui/callout";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import type { IconName } from "@/ui/icon";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { DividedCard, SettingsIconTile, SettingsRow, SettingsSection } from "@/ui/settings-layout";

import { CheckoutTrust } from "./checkout-trust";
import { RunnerOverrides } from "./runner-overrides";
import { WorkspaceVariables } from "./workspace-variables";
import { CheckoutForm } from "./checkout-form";

function Favorites({ runner, disabled }: { runner: RunnerSummary; disabled: boolean }) {
  const state = useModelFavorites(runner.runnerId);
  const error = state.readError ?? state.mutationError;
  if (!error && !state.favorites?.length) return null;
  return (
    <DividedCard>
      <CheckoutSettingsLink
        title="Favorite models"
        description={error ?? `Saved on ${runner.displayName}`}
        icon="star"
        busy={disabled || state.isMutationPending}
      >
        <SettingsSection
          title={runner.displayName}
          description="Removing a favorite updates all devices that use this computer."
        >
          {error ? (
            <Callout tone="destructive" title="Favorites unavailable" message={error} />
          ) : null}
          <DividedCard>
            {state.favorites?.map((model) => (
              <SettingsRow
                key={agentModelFavoriteKey(model)}
                title={model.modelId}
                description={`${model.providerId} · ${model.runtimeProfileId ?? model.runtimeKind}`}
                trailing={
                  <Button
                    command
                    size="sm"
                    icon="trash"
                    label="Remove"
                    disabled={disabled || !state.canMutate}
                    variant="plain"
                    onPress={() => state.toggleFavorite(model, [model])}
                  />
                }
              />
            ))}
          </DividedCard>
        </SettingsSection>
      </CheckoutSettingsLink>
    </DividedCard>
  );
}

function CheckoutSettingsLink({
  title,
  description,
  busy,
  disabled = false,
  icon,
  children,
}: PropsWithChildren<{
  title: string;
  description: string;
  busy: boolean;
  disabled?: boolean;
  icon: IconName;
}>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <SettingsRow
        title={title}
        description={description}
        leading={<SettingsIconTile icon={icon} />}
        onPress={
          busy || disabled
            ? undefined
            : () => {
                blurFocusedField();
                setOpen(true);
              }
        }
      />
      <InPlaceSheet visible={open} title={title} dismissible={!busy} onClose={() => setOpen(false)}>
        {children}
      </InPlaceSheet>
    </>
  );
}

type CheckoutProps = {
  runner: RunnerSummary;
  busy: boolean;
  workspace: WorkspaceRecord;
};

function useCheckoutSettings(workspace: WorkspaceRecord, runner: RunnerSummary) {
  const settings = useRunnerFolderSettings(workspace, runner);
  const config = useQuery(repoConfigQueryOptions(workspace.workspaceId, null));
  return { ...settings, review: settings.read.data, config };
}

function CheckoutNotices({ settings }: { settings: ReturnType<typeof useCheckoutSettings> }) {
  const { scope, unavailable, review, read, config } = settings;
  return (
    <>
      {scope && !unavailable && read.isPending && (
        <Text tone="secondary">Reading repository settings…</Text>
      )}
      {!unavailable && read.error && (
        <Callout
          title="Cannot read repository settings"
          tone="destructive"
          message={read.error.message}
          action={
            <Button icon="refresh" label="Retry" command onPress={() => void read.refetch()} />
          }
        />
      )}
      {!unavailable && review?.blocked && (
        <Callout
          tone="warning"
          title={review.blocked.problem.message}
          message={review.blocked.problem.nextAction}
        />
      )}
      {config.error && (
        <Callout
          title="Cannot read workspace settings"
          tone="destructive"
          message={config.error.message}
          action={
            <Button
              icon="refresh"
              label="Retry"
              command
              loading={config.isFetching}
              onPress={() => void config.refetch()}
            />
          }
        />
      )}
    </>
  );
}

function RepositorySettingsCard({
  settings,
  workspaceId,
  displayName,
  busy,
}: {
  settings: ReturnType<typeof useCheckoutSettings>;
  workspaceId: string;
  displayName: string;
  busy: boolean;
}) {
  const { scope, review, read, config, unavailable } = settings;
  const checkout = review && scope ? { scope, review, displayName } : null;
  const refreshing = read.isFetching || busy;
  const active = unavailable ? null : checkout;
  return (
    <DividedCard>
      <SettingsRow
        leading={<SettingsIconTile icon="folder-git" />}
        title={`Folder on ${displayName}`}
        detail={
          <Text variant="monoSmall" tone="secondary" selectable>
            {settings.folder?.repoPath ?? "Folder unavailable"}
          </Text>
        }
      />
      {active && hasRepositoryTrustSettings(active.review) && (
        <CheckoutTrust
          key={`trust:${active.scope.repoPath}`}
          review={active.review}
          scope={active.scope}
          name={displayName}
          refreshing={refreshing}
          retry={() => void read.refetch()}
        />
      )}
      {checkout && (
        <CheckoutSettingsLink
          key={`actions:${checkout.scope.repoPath}`}
          title="Actions and worktrees"
          description={unavailable ?? "Commands and files for new worktrees"}
          icon="sliders"
          busy={busy}
          disabled={!!unavailable}
        >
          <RunnerOverrides
            runnerName={displayName}
            unavailable={unavailable}
            scope={checkout.scope}
            review={checkout.review}
            refreshing={refreshing}
          />
        </CheckoutSettingsLink>
      )}
      {config.data && (
        <CheckoutSettingsLink
          title="Environment variables"
          description={active ? "Values for terminals and commands" : "Workspace defaults only"}
          icon="terminal"
          busy={busy}
        >
          <WorkspaceVariables
            server={{ kind: "server", workspaceId, values: config.data.environment }}
            runner={active && { kind: "runner", ...active }}
            disabled={refreshing || config.isFetching}
          />
        </CheckoutSettingsLink>
      )}
    </DividedCard>
  );
}

function CheckoutOptions({ runner, workspace, busy }: CheckoutProps) {
  const settings = useCheckoutSettings(workspace, runner);
  const online = runner.status === "online";
  return (
    <>
      {settings.unavailable && (
        <Callout
          tone="warning"
          title={online ? "Folder unavailable" : "Computer unavailable"}
          message={settings.unavailable}
        />
      )}
      {settings.binding ? (
        <RepositorySettingsCard
          settings={settings}
          workspaceId={workspace.workspaceId}
          displayName={runner.displayName}
          busy={busy}
        />
      ) : (
        online && (
          <CheckoutForm runner={runner} workspace={workspace} git={settings.config.data?.git} />
        )
      )}
      <CheckoutNotices settings={settings} />
    </>
  );
}

type RunnerProps = Pick<CheckoutProps, "runner" | "busy">;

export function RunnerRepositories({ runner, busy }: RunnerProps) {
  const router = useRouter();
  const { workspaces, isLoading, error } = useMobileWorkspaces();
  const online = runner.status === "online";
  const repositories = repositoriesForRunner(workspaces, runner.runnerId);
  const create = online && (
    <Button
      size="sm"
      variant="plain"
      disabled={busy}
      icon="plus"
      label="New workspace"
      onPress={() => router.push(routes.runnerRepository(runner.runnerId))}
    />
  );
  if (isLoading) return <Text tone="secondary">Loading repositories…</Text>;
  if (error)
    return <Callout tone="destructive" title="Could not read repositories" message={error} />;
  return (
    <>
      {repositories.length ? (
        <SettingsSection title="Repositories" trailing={create}>
          <DividedCard>
            {repositories.map(({ workspace, linked, folder }) => {
              const { workspaceId, workspaceName } = workspace;
              return (
                <SettingsRow
                  key={workspaceId}
                  title={workspaceName}
                  leading={<WorkspaceTile workspace={workspace} />}
                  detail={
                    linked && (
                      <Text
                        variant="monoSmall"
                        tone="secondary"
                        numberOfLines={1}
                        ellipsizeMode="middle"
                      >
                        {folder?.repoPath ?? "Folder unavailable"}
                      </Text>
                    )
                  }
                  trailing={
                    !linked && (
                      <Text variant="subhead" weight="medium" tone={online ? "tint" : "secondary"}>
                        {online ? "Set up" : "Not set up"}
                      </Text>
                    )
                  }
                  accessibilityHint={
                    linked
                      ? "View the folder and settings on this computer."
                      : "Choose a Git folder or clone the repository."
                  }
                  onPress={
                    busy || (!linked && !online)
                      ? undefined
                      : () => router.push(routes.runnerRepository(runner.runnerId, workspaceId))
                  }
                />
              );
            })}
          </DividedCard>
        </SettingsSection>
      ) : online ? (
        <SettingsSection title="New workspace">
          <NewWorkspaceForm runner={runner} />
        </SettingsSection>
      ) : null}
      <Favorites runner={runner} disabled={busy} />
    </>
  );
}

function NewWorkspaceForm({
  runner,
  onCreated,
}: {
  runner: RunnerSummary;
  onCreated?: (id: string) => void;
}) {
  const { selectWorkspace } = useMobileWorkspaces();
  return (
    <CheckoutForm
      runner={runner}
      workspace={null}
      git={undefined}
      onCreated={(id) => {
        selectWorkspace(id);
        onCreated?.(id);
      }}
    />
  );
}

export function RunnerRepository({
  runner,
  workspaceId,
  busy,
}: RunnerProps & { workspaceId: string | undefined }) {
  const { workspaces, error, isLoading } = useMobileWorkspaces();
  const router = useRouter();
  const workspace = workspaces.find((row) => row.workspaceId === workspaceId);
  if (isLoading) return <Text tone="secondary">Loading repository…</Text>;
  if (error)
    return <Callout tone="destructive" title="Could not read repository" message={error} />;
  if (workspaceId && !workspace) {
    return (
      <Callout
        tone="warning"
        title="Repository unavailable"
        message="Go back and select an open repository."
      />
    );
  }
  if (!workspace) {
    if (runner.status !== "online")
      return (
        <Callout
          tone="warning"
          message={`Reconnect ${runner.displayName} to set up a workspace.`}
        />
      );
    return (
      <>
        <Stack.Screen options={{ title: "New workspace" }} />
        <NewWorkspaceForm
          runner={runner}
          onCreated={(id) => router.setParams({ workspaceId: id })}
        />
      </>
    );
  }
  return (
    <>
      <Stack.Screen options={{ title: workspace.workspaceName }} />
      <CheckoutOptions
        key={workspace.workspaceId}
        runner={runner}
        workspace={workspace}
        busy={busy}
      />
    </>
  );
}
