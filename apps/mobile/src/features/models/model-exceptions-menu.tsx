import type { RunnerId } from "@openducktor/contracts";
import { plural } from "@openducktor/frontend-core/lib/plural";
import { modelExceptionText } from "@openducktor/frontend-core/models/model-page-text";
import type { ModelException } from "@openducktor/frontend-core/models/model-list";
import type { ModelsPage } from "@openducktor/frontend-core/models/use-models-page";
import type { ReactElement } from "react";
import { StyleSheet } from "react-native-unistyles";
import { verticalTouchSlop } from "@/theme/tokens";
import { ActionMenu } from "@/ui/action-menu";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";

const HEIGHT = 26;
const SLOP = verticalTouchSlop(HEIGHT);

/** The runners that do not follow a model choice for all runners. A selected one opens its view. */
export function ModelExceptionsMenu({
  exceptions,
  modelName,
  page: { runnerName },
  onOpen,
}: {
  exceptions: readonly ModelException[];
  modelName: string;
  page: Pick<ModelsPage, "runnerName">;
  onOpen: (runnerId: RunnerId) => void;
}): ReactElement | null {
  if (!exceptions.length) return null;
  const label = plural(exceptions.length, "exception");
  return (
    <ActionMenu
      title="Exceptions"
      ownerKey={modelName}
      items={exceptions.map((exception) => ({
        id: exception.runnerId,
        title: runnerName(exception.runnerId),
        detail: modelExceptionText(exception),
      }))}
      onSelect={onOpen}
    >
      <Touchable
        feedback="opacity"
        radius={HEIGHT / 2}
        hitSlop={SLOP}
        accessibilityRole="button"
        accessibilityLabel={`${label} for ${modelName}`}
        accessibilityHint="Shows the runners with another choice."
        style={styles.badge}
      >
        <Text variant="caption2" weight="medium" tone="secondary">
          {label}
        </Text>
      </Touchable>
    </ActionMenu>
  );
}

const styles = StyleSheet.create((theme) => ({
  badge: {
    minHeight: HEIGHT,
    justifyContent: "center",
    paddingHorizontal: theme.space.sm,
    borderRadius: theme.radius.pill,
    borderWidth: 1,
    borderColor: theme.desktop.border,
  },
}));
