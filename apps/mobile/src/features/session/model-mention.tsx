import { modelMentionLabel, type ModelTarget, type RuntimeKind } from "@openducktor/contracts";
import { useSessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import {
  MODEL_UNAVAILABLE_GUIDANCE,
  useModelMentionDisplay,
} from "@openducktor/frontend-core/sessions/composer/model-mentions";
import { useState } from "react";
import { Text as NativeText, Platform, View } from "react-native";
import { useAppTheme } from "@/theme/app-theme-context";
import { useFeedbackStore } from "@/app-shell/app-services";
import { RuntimeIcon } from "@/ui/brand-icons";
import { useFontScale } from "@/ui/window-metrics";
import { useSessionTarget } from "./session-target";
import { inlineModelName, modelMentionStyle, showModelDetails } from "./model-mention-presentation";

export function ModelMentionText({
  target,
  compact = false,
}: {
  target: ModelTarget;
  compact?: boolean;
}) {
  const { workspace, identity } = useSessionTarget();
  const scope = useSessionMentionScope(
    workspace.workspaceId,
    null,
    identity.workingDirectory,
    identity.runnerId,
  );
  const display = useModelMentionDisplay(scope, target);
  const unavailable = display?.unavailable ?? false;
  const { feedback } = useFeedbackStore();
  return (
    <InlineModelMention
      model={{
        label: display?.label ?? target.modelId,
        description: modelMentionLabel(target),
        runtimeKind: target.runtimeKind,
      }}
      compact={compact}
      unavailable={unavailable}
      onPress={() => showModelDetails(feedback, target, unavailable)}
    />
  );
}

// Keep the interactive label in the attributed string so VoiceOver can reach it.
export function InlineModelMention({
  model,
  unavailable = false,
  compact = false,
  onPress,
}: {
  model: { runtimeKind: RuntimeKind; label: string; description: string };
  unavailable?: boolean;
  compact?: boolean;
  onPress?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const theme = useAppTheme();
  const fontScale = useFontScale();
  const style = modelMentionStyle(theme, unavailable, compact);
  const iconSize = Math.round(style.fontSize * fontScale);
  // Center the inline icon on the capitals. iOS places it lower than Android.
  const translateY = Math.round(iconSize * 0.15) * (Platform.OS === "ios" ? -1 : 1);
  return (
    <NativeText
      accessibilityRole="button"
      accessibilityLabel={
        unavailable ? `${model.description}. ${MODEL_UNAVAILABLE_GUIDANCE}` : model.description
      }
      accessibilityState={onPress ? undefined : { expanded }}
      onPress={onPress ?? (() => setExpanded(!expanded))}
      style={style}
    >
      <View pointerEvents="none" style={{ transform: [{ translateY }] }}>
        <RuntimeIcon runtimeKind={model.runtimeKind} size={iconSize} />
      </View>
      {"\u00a0"}
      {unavailable ? "Unavailable · " : ""}
      {expanded ? model.description : inlineModelName(model.label, fontScale)}
    </NativeText>
  );
}
