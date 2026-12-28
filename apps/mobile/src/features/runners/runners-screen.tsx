import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import { useRunnerManagement } from "@openducktor/frontend-core/queries/runner-management";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { StyleSheet } from "react-native-unistyles";
import { useTabBarSpace } from "@/navigation/tab-bar/tab-bar-metrics";
import { Callout } from "@/ui/callout";
import { Button } from "@/ui/button";
import { Screen } from "@/ui/screen";
import { RunnerManagement } from "./runner-management";
import { RunnerCheckout } from "./runner-checkout";

export function RunnersScreen() {
  const paddingBottom = useTabBarSpace({ automaticInsets: true });
  const manage = useRunnerManagement();
  const machine = useRunnerSelection();
  return (
    <Screen background="grouped">
      <KeyboardAwareScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        bottomOffset={84}
        contentContainerStyle={[styles.content, { paddingBottom }]}
      >
        {manage.list.error ? (
          <Callout
            tone="destructive"
            title="Could not read the runners"
            message={manage.list.error.message}
            action={<Button label="Retry" size="sm" onPress={() => void manage.list.refetch()} />}
          />
        ) : null}
        {manage.supported ? (
          <>
            <RunnerManagement manage={manage} />
            <RunnerCheckout machine={machine} />
          </>
        ) : (
          <Callout
            tone="warning"
            title="Runners unavailable"
            message="Connect to a host that supports remote runners."
          />
        )}
      </KeyboardAwareScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: {
    width: "100%",
    maxWidth: theme.layout.readableWidth,
    alignSelf: "center",
    gap: theme.space.xxl,
    paddingHorizontal: theme.layout.screenPadding,
    paddingTop: theme.space.lg,
  },
}));
