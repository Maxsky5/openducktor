import type { CloneProtocol, WorkspaceRecord } from "@openducktor/contracts";
import { canSelectRunner, useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import { repoConfigQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { checkoutMutationKey } from "@openducktor/frontend-core/workspaces/checkout-setup";
import { useLinkTarget } from "@openducktor/frontend-core/workspaces/use-link-target";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { useNavigation } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { StyleSheet } from "react-native-unistyles";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { WorkspaceTile } from "@/features/workspaces/workspace-tile";
import { closeScreen } from "@/navigation/close-screen";
import { GroupedSheet } from "@/navigation/grouped-sheet";
import { useAppTheme } from "@/theme/app-theme-context";
import { Callout } from "@/ui/callout";
import { FormBody } from "@/ui/form-rows";
import { useScreenEndSpace } from "@/ui/screen";
import { EmptyState } from "@/ui/states";
import { Text } from "@/ui/text";
import { CheckoutForm } from "./checkout-form";
import { ReadError } from "./runner-checkout";
import { RunnerField, RunnerName } from "./runner-field";

const TITLE = "Link another runner";

/** Links a workspace to a folder or a new clone on one more runner, as the desktop dialog. */
export function LinkRunnerSheet({
  workspaceId,
  initialProtocol,
}: {
  workspaceId: string | null;
  initialProtocol: CloneProtocol | undefined;
}) {
  const { workspaces, isLoading } = useMobileWorkspaces();
  const workspace = workspaces.find((row) => row.workspaceId === workspaceId);
  if (workspace) return <LinkRunner workspace={workspace} initialProtocol={initialProtocol} />;
  return (
    <GroupedSheet title={TITLE} loading={isLoading} loadingLabel="Loading the workspace…">
      <EmptyState
        icon="link-off"
        title="Workspace Not Open"
        message="Close this sheet and select an open workspace."
      />
    </GroupedSheet>
  );
}

function LinkRunner({
  workspace,
  initialProtocol,
}: {
  workspace: WorkspaceRecord;
  initialProtocol: CloneProtocol | undefined;
}) {
  const navigation = useNavigation();
  const theme = useAppTheme();
  const endSpace = useScreenEndSpace(theme.space.xxl);
  const target = useLinkTarget(workspace);
  // This keeps the current runner of the workspace, so the new link does not replace it.
  useRunnerSelection(workspace);
  const config = useQuery(repoConfigQueryOptions(workspace.workspaceId, null));
  const linking = useIsMutating({ mutationKey: checkoutMutationKey }) > 0;
  const [linked, setLinked] = useState(false);
  const { runner } = target;
  const selectable = canSelectRunner(target.choice);
  // The workspace list can show the new link before the sheet closes.
  const problem = linking || linked ? null : target.problem;
  return (
    <GroupedSheet
      title={TITLE}
      closable={!linking}
      loading={target.isPending || config.isPending}
      loadingLabel="Loading runners…"
    >
      <KeyboardAwareScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        bottomOffset={84}
        contentContainerStyle={{ paddingBottom: endSpace }}
      >
        <FormBody>
          <View style={styles.workspace}>
            <WorkspaceTile workspace={workspace} size="lg" />
            <View style={styles.name}>
              <Text weight="medium">{workspace.workspaceName}</Text>
              {runner && !selectable ? (
                <RunnerName
                  identity={{ status: runner.status, label: runner.displayName, problem: null }}
                />
              ) : null}
            </View>
          </View>
          {selectable ? <RunnerField choice={target.choice} disabled={linking} /> : null}
          <ReadError
            title="Cannot read workspace settings"
            error={config.error}
            onRetry={() => void config.refetch()}
            loading={config.isFetching}
          />
          {problem ? <Callout tone="warning" message={problem} /> : null}
          {runner && !problem ? (
            <CheckoutForm
              key={runner.runnerId}
              runner={runner}
              workspace={workspace}
              git={config.data?.git}
              initialProtocol={initialProtocol}
              onLinked={() => {
                setLinked(true);
                closeScreen(navigation);
              }}
            />
          ) : null}
        </FormBody>
      </KeyboardAwareScrollView>
    </GroupedSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  workspace: { flexDirection: "row", alignItems: "center", gap: theme.space.md },
  name: { flexShrink: 1, gap: theme.space.xs },
}));
