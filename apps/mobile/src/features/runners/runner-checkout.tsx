import type { RunnerSummary, WorkspaceRecord } from "@openducktor/contracts";
import {
  useRunnerFolderSettings,
  hasRepositoryTrustSettings,
} from "@openducktor/frontend-core/queries/checkout-review";
import { useRunnerName } from "@openducktor/frontend-core/queries/runners";
import { repositoriesForRunner } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { repoConfigQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { useQuery } from "@tanstack/react-query";
import { Stack, useRouter } from "expo-router";
import { type ComponentProps, type PropsWithChildren, useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { WorkspaceTile } from "@/features/workspaces/workspace-tile";
import { routes } from "@/navigation/routes";
import { Button } from "@/ui/button";
import { LoadingState } from "@/ui/states";
import { Text } from "@/ui/text";
import { Callout } from "@/ui/callout";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { Icon, type IconName } from "@/ui/icon";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { DividedCard, SettingsIconTile, SettingsRow, SettingsSection } from "@/ui/settings-layout";

import { CheckoutTrust } from "./checkout-trust";
import { RepositoryFolder, WorktreeFolder } from "./runner-folders";
import { RunnerOverrides } from "./runner-overrides";
import { WorkspaceVariables } from "./workspace-variables";
import { CheckoutForm } from "./checkout-form";
import { RunnerHeading } from "./runner-field";
import { ReconnectGuide } from "./runner-problem";

function CheckoutSettingsLink({
  title,
  busy,
  disabled = false,
  icon,
  children,
}: PropsWithChildren<{
  title: string;
  busy: boolean;
  disabled?: boolean;
  icon: IconName;
}>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <SettingsRow
        title={title}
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

export function ReadError({
  title,
  error,
  onRetry,
  loading = false,
}: {
  title: string;
  error: Error | null;
  onRetry: () => void;
  loading?: boolean;
}) {
  return error ? (
    <Callout
      title={title}
      tone="destructive"
      message={error.message}
      action={<Button icon="refresh" label="Retry" command loading={loading} onPress={onRetry} />}
    />
  ) : null;
}

/** The variables of the workspace, and those of the runner while its folder is readable. */
function VariablesLink({
  settings,
  workspaceId,
  runner,
  refreshing,
  busy,
}: {
  settings: ReturnType<typeof useCheckoutSettings>;
  workspaceId: string;
  runner: ComponentProps<typeof WorkspaceVariables>["runner"];
  refreshing: boolean;
  busy: boolean;
}) {
  const { config, read, unavailable } = settings;
  return (
    <CheckoutSettingsLink
      title="Environment variables"
      icon="terminal"
      busy={busy}
      disabled={!config.data || (!unavailable && read.isPending)}
    >
      {config.data && (
        <WorkspaceVariables
          server={{ kind: "server", workspaceId, values: config.data.environment }}
          runner={runner}
          disabled={refreshing || config.isFetching}
        />
      )}
    </CheckoutSettingsLink>
  );
}

function RepositorySettingsCard({
  settings,
  workspace,
  runner,
  busy,
}: {
  settings: ReturnType<typeof useCheckoutSettings>;
  workspace: WorkspaceRecord;
  runner: RunnerSummary;
  busy: boolean;
}) {
  const { workspaceId } = workspace;
  const { scope, folder, review, read, unavailable, config } = settings;
  const runnerName = useRunnerName(runner);
  // An offline runner does not report its folder. The workspace defaults stay open for edits.
  const online = runner.status === "online";
  const checkout = review && scope ? { kind: "runner" as const, scope, review, runnerName } : null;
  const refreshing = read.isFetching || busy;
  const active = unavailable ? null : checkout;
  const folderProps = {
    workspaceId,
    disabled: busy || !!unavailable,
  };
  return (
    <DividedCard>
      {(folder || online) && <RepositoryFolder {...folderProps} checkout={folder} />}
      {folder && <WorktreeFolder {...folderProps} checkout={folder} />}
      {(folder || online) && (
        <CheckoutSettingsLink
          key={`actions:${scope?.repoPath}`}
          title="Actions and worktrees"
          icon="sliders"
          busy={busy}
          // The workspace actions decide the choices of each action.
          disabled={!active || config.isPending}
        >
          {checkout && (
            <RunnerOverrides
              workspace={workspace}
              runnerName={runnerName}
              unavailable={unavailable}
              scope={checkout.scope}
              review={checkout.review}
              refreshing={refreshing}
            />
          )}
        </CheckoutSettingsLink>
      )}
      <VariablesLink
        settings={settings}
        workspaceId={workspaceId}
        runner={active}
        refreshing={refreshing}
        busy={busy}
      />
      {/* The review decides if the repository needs trust, so its row comes last and moves nothing. */}
      {active && hasRepositoryTrustSettings(active.review) && (
        <CheckoutTrust
          key={`trust:${active.scope.repoPath}`}
          review={active.review}
          scope={active.scope}
          runner={runner}
          refreshing={refreshing}
          retry={() => void read.refetch()}
        />
      )}
    </DividedCard>
  );
}

function CheckoutOptions({ runner, workspace, busy }: CheckoutProps) {
  const settings = useCheckoutSettings(workspace, runner);
  const { unavailable, review, read, config } = settings;
  const online = runner.status === "online";
  return (
    <>
      <View style={styles.section}>
        <RunnerHeading runner={runner} />
        <ReconnectGuide runner={runner} />
        {unavailable && runner.status !== "offline" && (
          <Callout tone="warning" title="Folder unavailable" message={unavailable} />
        )}
        {settings.binding ? (
          <RepositorySettingsCard
            settings={settings}
            workspace={workspace}
            runner={runner}
            busy={busy}
          />
        ) : (
          online && <CheckoutForm runner={runner} workspace={workspace} git={config.data?.git} />
        )}
      </View>
      {!unavailable && (
        <ReadError
          title="Cannot read repository settings"
          error={read.error}
          onRetry={() => void read.refetch()}
        />
      )}
      {!unavailable && review?.blocked && (
        <Callout
          tone="warning"
          title={review.blocked.problem.message}
          message={review.blocked.problem.nextAction}
        />
      )}
      <ReadError
        title="Cannot read workspace settings"
        error={config.error}
        onRetry={() => void config.refetch()}
        loading={config.isFetching}
      />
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
      variant="outline"
      disabled={busy}
      icon="plus"
      label="New workspace"
      onPress={() => router.push(routes.runnerRepository(runner.runnerId))}
    />
  );
  if (isLoading) return <LoadingState label="Loading repositories" />;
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
                  leading={<WorkspaceTile workspace={workspace} size="md" />}
                  detail={
                    linked &&
                    (folder || online) && (
                      <Text
                        variant="monoSmall"
                        tone="tertiary"
                        numberOfLines={1}
                        ellipsizeMode="head"
                      >
                        {folder?.repoPath ?? "Folder unavailable"}
                      </Text>
                    )
                  }
                  trailing={
                    !linked &&
                    online && (
                      <View style={styles.link}>
                        <Icon name="link-2" size={14} color="tint" />
                        <Text variant="subhead" weight="medium" tone="tint">
                          Link
                        </Text>
                      </View>
                    )
                  }
                  accessibilityLabel={linked ? workspaceName : `Link repository ${workspaceName}`}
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
          <CheckoutForm runner={runner} />
        </SettingsSection>
      ) : null}
    </>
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
  if (isLoading) return <LoadingState label="Loading repository" />;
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
        <RunnerHeading runner={runner} />
        <CheckoutForm runner={runner} onCreated={(id) => router.setParams({ workspaceId: id })} />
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

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.space.lg },
  link: { flexDirection: "row", alignItems: "center", gap: theme.space.xs },
}));
