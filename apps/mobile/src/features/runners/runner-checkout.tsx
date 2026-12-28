import { WorkspaceVariables } from "./workspace-variables";
import {
  agentModelFavoriteKey,
  type WorkspaceRecord,
  type RunnerSummary,
} from "@openducktor/contracts";
import { type RunnerChoice } from "@openducktor/frontend-core/queries/runners";
import { useSharedRepoSettingsReview } from "@openducktor/frontend-core/queries/shared-repo-files";
import { repoConfigQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { useWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useQuery, useIsMutating } from "@tanstack/react-query";
import { checkoutMutationKey } from "@openducktor/frontend-core/workspaces/checkout-setup";
import { useState } from "react";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { useModelFavorites } from "@/features/model-picker/use-model-favorites";
import { WorkspaceSelectField } from "@/features/workspaces/workspace-select-field";
import { Button } from "@/ui/button";
import { Text } from "@/ui/text";
import { FormBody } from "@/ui/form-rows";
import { Callout } from "@/ui/callout";
import { SettingsSection } from "@/ui/settings-layout";
import { RunnerField, RunnerLabel } from "./runner-field";
import { CheckoutTrust } from "./checkout-trust";
import { RunnerOverrides } from "./runner-overrides";
import { CheckoutForm } from "./checkout-form";

function Favorites({ runner }: { runner: RunnerSummary }) {
  const state = useModelFavorites(runner.runnerId);
  const error = state.readError ?? state.mutationError;
  if (!error && !state.favorites?.length) return null;
  return (
    <SettingsSection
      title={`Favorites on ${runner.displayName}`}
      description="Removing a model here updates all clients."
    >
      {error ? <Callout tone="destructive" title="Favorites unavailable" message={error} /> : null}
      {state.favorites?.map((model) => (
        <FormBody key={agentModelFavoriteKey(model)}>
          <Text>
            {model.modelId} · {model.providerId} · {model.runtimeProfileId ?? model.runtimeKind}
          </Text>
          <Button
            command
            size="sm"
            label="Remove favorite"
            disabled={!state.canMutate}
            variant="outline"
            onPress={() => state.toggleFavorite(model, [model])}
          />
        </FormBody>
      ))}
    </SettingsSection>
  );
}

function BoundCheckout({
  scope,
  runner,
  busy,
}: {
  scope: WorkspaceCheckoutRef;
  runner: RunnerSummary;
  busy: boolean;
}) {
  const read = useSharedRepoSettingsReview(scope);
  const retry = () => void read.refetch();
  if (read.error)
    return (
      <Callout
        title="Cannot read checkout settings"
        tone="destructive"
        message={read.error.message}
        action={<Button label="Retry" command onPress={retry} />}
      />
    );
  if (!read.data) return <Text>Reading checkout settings…</Text>;
  if (read.data.repoPath !== scope.repoPath)
    return (
      <Callout
        title="Checkout changed"
        tone="warning"
        message="Open the current repository folder again."
      />
    );
  return (
    <>
      <SettingsSection title="Repository trust">
        <CheckoutTrust
          review={read.data}
          scope={scope}
          name={runner.displayName}
          refreshing={read.isFetching || busy}
          retry={retry}
        />
      </SettingsSection>
      <RunnerOverrides scope={scope} review={read.data} refreshing={read.isFetching || busy} />
    </>
  );
}

function CheckoutList({
  workspace,
  runner,
  busy,
}: {
  workspace: WorkspaceRecord;
  runner: RunnerSummary | null;
  busy: boolean;
}) {
  const scope = useWorkspaceCheckout(workspace, runner?.runnerId);
  const config = useQuery(repoConfigQueryOptions(workspace.workspaceId, null));
  const bound = workspace.checkouts.some((entry) => entry.runnerId === runner?.runnerId);
  return (
    <>
      {workspace.checkouts.map(({ runnerId, checkout }) => (
        <FormBody key={runnerId}>
          <RunnerLabel runnerId={runnerId} />
          <Text selectable variant="monoSmall">
            {checkout?.repoPath ?? "Folder unavailable"}
          </Text>
        </FormBody>
      ))}
      {config.error ? (
        <Callout
          title="Cannot read workspace settings"
          tone="destructive"
          message={config.error.message}
          action={
            <Button
              label="Retry"
              command
              loading={config.isFetching}
              onPress={() => void config.refetch()}
            />
          }
        />
      ) : config.data ? (
        <WorkspaceVariables
          target={{
            kind: "server",
            workspaceId: workspace.workspaceId,
            values: config.data.environment,
          }}
          disabled={busy || config.isFetching}
        />
      ) : (
        <Text>Reading workspace settings…</Text>
      )}
      {runner && bound && scope ? (
        <BoundCheckout
          key={JSON.stringify([scope.runnerId, scope.repoPath])}
          runner={runner}
          scope={scope}
          busy={busy}
        />
      ) : null}
      {runner && bound && !scope ? (
        <Callout
          tone="warning"
          title="Checkout unavailable"
          message={`Restore the original checkout on ${runner.displayName} to continue.`}
        />
      ) : null}
      {runner && !bound ? (
        <CheckoutForm
          key={runner.runnerId}
          runner={runner}
          workspace={workspace}
          git={config.data?.git}
        />
      ) : null}
    </>
  );
}

export function RunnerCheckout({ machine }: { machine: RunnerChoice }) {
  const { selectedWorkspace, workspaces, selectWorkspace } = useMobileWorkspaces();
  const [creating, setCreating] = useState(false);
  const busy = useIsMutating({ mutationKey: checkoutMutationKey }) > 0;
  const { runner } = machine;
  const ready = machine.ready && runner ? runner : null;
  return (
    <>
      <SettingsSection
        title="Workspace checkouts"
        description="Each runner can have one checkout per workspace. Trust applies only to its folder."
      >
        <RunnerField choice={machine} disabled={busy} />
        {workspaces.length ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            label={creating ? "Existing workspace" : "New workspace"}
            onPress={() => setCreating(!creating)}
          />
        ) : null}
        {creating || !selectedWorkspace ? (
          ready ? (
            <CheckoutForm
              key={ready.runnerId}
              runner={ready}
              workspace={null}
              git={undefined}
              onCreated={(id) => {
                selectWorkspace(id);
                setCreating(false);
              }}
            />
          ) : null
        ) : (
          <>
            <WorkspaceSelectField
              workspace={selectedWorkspace}
              workspaces={workspaces}
              onSelect={selectWorkspace}
              canChange={!busy && workspaces.length > 1}
            />
            <CheckoutList
              key={selectedWorkspace.workspaceId}
              runner={ready}
              busy={busy}
              workspace={selectedWorkspace}
            />
          </>
        )}
      </SettingsSection>
      {runner ? <Favorites runner={runner} /> : null}
    </>
  );
}
