import { REMOTE_RUNNERS_CAPABILITY } from "@openducktor/contracts";
import { useHostCapability } from "@openducktor/frontend-core/connection/use-host-capability";
import { useRunners } from "@openducktor/frontend-core/queries/runners";
import {
  type RunnerManagement as Manage,
  useRunnerManagement,
} from "@openducktor/frontend-core/queries/runner-management";
import { checkoutMutationKey } from "@openducktor/frontend-core/workspaces/checkout-setup";
import { useIsMutating } from "@tanstack/react-query";
import {
  Stack,
  useLocalSearchParams,
  useNavigation,
  usePreventRemove,
  useRouter,
} from "expo-router";
import { type PropsWithChildren, useEffect } from "react";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { StyleSheet } from "react-native-unistyles";
import { closeScreen } from "@/navigation/close-screen";
import { routes } from "@/navigation/routes";
import { useTabBarSpace } from "@/navigation/tab-bar/tab-bar-metrics";
import { Callout } from "@/ui/callout";
import { Button } from "@/ui/button";
import { Screen } from "@/ui/screen";
import { LoadingState } from "@/ui/states";
import { RunnerRegistrationSheet } from "./runner-registration-sheet";
import { RunnerDetails, RunnerList } from "./runner-management";
import { RunnerRepositories, RunnerRepository } from "./runner-checkout";
import { RunnerResources } from "./runner-resources";

function RunnerPage({
  list,
  supported,
  children,
}: PropsWithChildren<Pick<Manage, "list" | "supported">>) {
  const tabBarSpace = useTabBarSpace({ automaticInsets: true });
  return (
    <Screen background="grouped">
      <KeyboardAwareScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        bottomOffset={84}
        contentContainerStyle={styles.content(tabBarSpace)}
      >
        {!supported ? (
          <Callout
            tone="warning"
            title="Runners unavailable"
            message="Connect to a host that supports remote runners."
          />
        ) : list.error ? (
          <Callout
            tone="destructive"
            title="Could not read the runners"
            message={list.error.message}
            action={
              <Button
                icon="refresh"
                label="Retry"
                size="sm"
                variant="gray"
                onPress={() => void list.refetch()}
              />
            }
          />
        ) : list.isPending ? (
          <LoadingState label="Loading runners" />
        ) : (
          children || (
            <Callout
              tone="warning"
              title="Runner unavailable"
              message="Go back and select a registered runner."
            />
          )
        )}
      </KeyboardAwareScrollView>
    </Screen>
  );
}

export function RunnersScreen() {
  const manage = useRunnerManagement();
  const router = useRouter();
  const busy = useIsMutating({ mutationKey: checkoutMutationKey }) > 0;
  usePreventRemove(busy || manage.change.isPending, () => {});
  const openRunner = (id: string) => router.push(routes.runner(id));
  return (
    <RunnerPage list={manage.list} supported={manage.supported}>
      <RunnerList manage={manage} onOpen={openRunner} busy={busy} />
      <RunnerRegistrationSheet manage={manage} onSelect={openRunner} />
    </RunnerPage>
  );
}

export function RunnerScreen() {
  const { runnerId } = useLocalSearchParams<{ runnerId: string }>();
  const navigation = useNavigation();
  const manage = useRunnerManagement();
  const forgotten = manage.change.isSuccess && manage.change.variables.kind === "forget";
  const runner = manage.list.data?.runners.find((row) => row.runnerId === runnerId);
  const busy = useIsMutating({ mutationKey: checkoutMutationKey }) > 0;
  usePreventRemove(busy || manage.change.isPending, () => {});
  // The screen of a forgotten runner has nothing left to show.
  useEffect(() => {
    if (forgotten && navigation.isFocused()) closeScreen(navigation);
  }, [forgotten, navigation]);
  return (
    <RunnerPage list={manage.list} supported={manage.supported}>
      {runner && (
        <>
          <Stack.Screen options={{ title: runner.displayName }} />
          <RunnerDetails machine={runner} manage={manage} busy={busy} />
          <RunnerResources runner={runner} />
          <RunnerRepositories runner={runner} busy={busy || manage.change.isPending} />
          <RunnerRegistrationSheet manage={manage} />
        </>
      )}
    </RunnerPage>
  );
}

export function RunnerRepositoryScreen() {
  const { runnerId, workspaceId } = useLocalSearchParams<{
    runnerId: string;
    workspaceId?: string;
  }>();
  const supported = useHostCapability(REMOTE_RUNNERS_CAPABILITY);
  const list = useRunners();
  const runner = list.data?.runners.find((row) => row.runnerId === runnerId);
  const busy = useIsMutating({ mutationKey: checkoutMutationKey }) > 0;
  usePreventRemove(busy, () => {});
  return (
    <RunnerPage list={list} supported={supported}>
      {runner && <RunnerRepository runner={runner} workspaceId={workspaceId} busy={busy} />}
    </RunnerPage>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: (tabBarSpace: number) => ({
    width: "100%",
    maxWidth: theme.layout.readableWidth,
    alignSelf: "center",
    gap: theme.space.xxl,
    paddingHorizontal: theme.layout.screenPadding,
    paddingTop: theme.space.lg,
    paddingBottom: tabBarSpace + theme.space.lg,
  }),
}));
