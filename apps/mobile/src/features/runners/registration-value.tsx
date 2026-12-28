import { useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useClipboardCopy } from "@/platform/use-clipboard-copy";
import { IconButton } from "@/ui/icon-button";
import { DividedCard } from "@/ui/settings-layout";
import { Text } from "@/ui/text";

/** A command or a hidden token of a runner, with its copy control. */
export function RegistrationValue({ value, secret = false }: { value: string; secret?: boolean }) {
  const { copyText } = useClipboardCopy();
  const [visible, setVisible] = useState(false);
  const hidden = secret && !visible;
  return (
    <DividedCard>
      <View style={styles.valueRow}>
        <View style={styles.value}>
          <Text
            variant="monoSmall"
            selectable={!hidden}
            accessibilityLabel={hidden ? "Token hidden" : undefined}
          >
            {hidden ? "•••• •••• ••••" : value}
          </Text>
        </View>
        {secret && (
          <IconButton
            icon={visible ? "eye-off" : "eye"}
            size={18}
            color="secondaryLabel"
            accessibilityLabel={visible ? "Hide token" : "Show token"}
            onPress={() => setVisible(!visible)}
          />
        )}
        <IconButton
          icon="copy"
          size={18}
          color="secondaryLabel"
          accessibilityLabel={secret ? "Copy token" : "Copy command"}
          onPress={() =>
            void copyText(value, {
              copied: secret ? "Token copied." : "Command copied.",
              failed: secret ? "The token was not copied." : "The command was not copied.",
            })
          }
        />
      </View>
    </DividedCard>
  );
}

const styles = StyleSheet.create((theme) => ({
  valueRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingStart: theme.space.md,
    paddingEnd: theme.space.xs,
  },
  value: { flex: 1, paddingEnd: theme.space.xs, paddingVertical: theme.space.sm },
}));
