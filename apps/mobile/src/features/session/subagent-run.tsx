import type { RuntimeKind, SubagentRun } from "@openducktor/contracts";
import type { SessionMentionScope } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import {
  type SubagentModel,
  useRunPresentation,
} from "@openducktor/frontend-core/sessions/session-view/use-run-presentation";
import {
  type SubagentControls,
  useSubagentAction,
} from "@openducktor/frontend-core/sessions/session-view/use-subagent-action";
import { useState, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AnchoredPopover, type PopoverView } from "@/ui/anchored-popover";
import { ScrollView } from "react-native-gesture-handler";
import { RuntimeIcon } from "@/ui/brand-icons";
import { Button } from "@/ui/button";
import { StopButton } from "../composer/composer-controls";
import { useCommandBlocked } from "@/host-session/active-session-context";
import { Icon } from "@/ui/icon";
import { useClipboardCopy } from "@/platform/use-clipboard-copy";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { useFontScale } from "@/ui/window-metrics";
import { StatusDot } from "@/ui/status-dot";
import { InlineModelMention } from "./model-mention";
import type { SubagentTone } from "./panels/subagent-rows";

const STATUS_COLORS = {
  pending: "mutedForeground",
  running: "statusRunning",
  success: "successAccent",
  cancelled: "mutedForeground",
  destructive: "destructive",
  warning: "statusInputUnread",
} as const;

export function SubagentIcon({
  runtimeKind,
  tone,
}: {
  runtimeKind: RuntimeKind;
  tone: SubagentTone;
}) {
  return (
    <View>
      <RuntimeIcon runtimeKind={runtimeKind} size={16} />
      <View style={styles.dot}>
        <StatusDot color={STATUS_COLORS[tone]} running={tone === "running"} />
      </View>
    </View>
  );
}

export function RunHeading({ title, status }: { title: string; status: string }) {
  return (
    <View style={styles.line}>
      <Text accessibilityRole="header" variant="subhead" weight="semibold" style={styles.title}>
        {title}
      </Text>
      <Text variant="caption1" tone="secondary">
        {status}
      </Text>
    </View>
  );
}

export function RunText({
  label,
  children,
  error = false,
}: {
  label: string;
  children: ReactNode;
  error?: boolean;
}) {
  return (
    <View style={styles.section}>
      <Text variant="caption1" weight="medium" tone="secondary">
        {label}
      </Text>
      <Text variant="footnote" tone={error ? "red" : "label"} selectable>
        {children}
      </Text>
    </View>
  );
}

export function RunModel({ model }: { model: SubagentModel }) {
  const [expanded, setExpanded] = useState(false);
  const { copyText } = useClipboardCopy();
  const fontScale = useFontScale();
  return (
    <View style={styles.line}>
      <Touchable
        feedback="opacity"
        accessibilityRole="button"
        accessibilityLabel={model.description}
        accessibilityState={{ expanded }}
        accessibilityHint={`${expanded ? "Hide" : "Show"} model details. Long press to copy.`}
        onPress={() => setExpanded(!expanded)}
        onLongPress={() =>
          void copyText(model.description, {
            copied: "Model details copied.",
            failed: "Could not copy the model details.",
          })
        }
        style={styles.model}
        containerStyle={styles.value}
      >
        <RuntimeIcon runtimeKind={model.runtimeKind} size={Math.round(16 * fontScale)} />
        <Text variant="footnote" weight="medium" style={styles.value}>
          {expanded ? model.description : model.label}
          {model.effort ? (
            <Text variant="caption1" tone="secondary">{`  ${model.effort}`}</Text>
          ) : null}
          {model.speed ? (
            <Text variant="caption1" tone="secondary">{`  ${model.speed}`}</Text>
          ) : null}
        </Text>
        <Icon name={expanded ? "chevron-up" : "chevron-down"} size={14} color="secondaryLabel" />
      </Touchable>
    </View>
  );
}

function RunPrompt({
  details,
  preview,
}: {
  details: ReturnType<typeof useRunPresentation>;
  preview: boolean;
}) {
  const [raw, setRaw] = useState(false);
  if (!details.prompt.length)
    return preview ? null : (
      <Text variant="footnote" tone="secondary">
        Prompt history unavailable
      </Text>
    );
  return (
    <View style={styles.section}>
      <View style={styles.line}>
        <Text variant="caption1" weight="medium" tone="secondary" style={styles.title}>
          Prompt
        </Text>
        {details.original && (
          <Button
            variant="plain"
            size="sm"
            label={raw ? "Show formatted" : "Show original"}
            onPress={() => setRaw(!raw)}
          />
        )}
      </View>
      <Text variant="footnote" selectable>
        {raw && details.original
          ? details.original
          : details.prompt.map((part) =>
              part.kind === "text" ? (
                part.text
              ) : (
                <InlineModelMention key={part.start} model={part} compact />
              ),
            )}
      </Text>
    </View>
  );
}

export function SubagentRunDetails({
  run,
  status,
  modelScope,
  prompt,
  popover,
}: {
  run: SubagentRun;
  status: string;
  modelScope: SessionMentionScope | null;
  prompt?: string | undefined;
  popover?: PopoverView;
}) {
  const details = useRunPresentation(modelScope, run, prompt);
  const { model, sections, delivery } = details;
  const content = (
    <View style={styles.details}>
      <View>
        <RunHeading title={run.title} status={status} />
        <RunModel model={model} />
      </View>
      {sections.map((section) => (
        <RunText key={section.label} label={section.label} error={!!section.error}>
          {section.text}
        </RunText>
      ))}
      <RunPrompt details={details} preview={!!popover} />
      {(popover || delivery) && (
        <View style={styles.footer}>
          {popover && (
            <Text variant="caption1" tone="secondary">
              OpenDucktor subagent
            </Text>
          )}
          {delivery && (
            <View style={styles.line}>
              {run.delivery === "delivered" && (
                <Icon name="check-check" size={14} color="secondaryLabel" />
              )}
              <Text
                variant="caption1"
                tone={
                  run.delivery === "failed"
                    ? "red"
                    : run.delivery === "unknown"
                      ? "amber"
                      : "secondary"
                }
              >
                {delivery}
              </Text>
            </View>
          )}
        </View>
      )}
    </View>
  );
  if (!popover) return content;
  return (
    <AnchoredPopover popover={popover} accessibilityLabel="Subagent details">
      {() => <ScrollView>{content}</ScrollView>}
    </AnchoredPopover>
  );
}

export function SubagentAction({ controls }: { controls: SubagentControls }) {
  const { run } = controls;
  const action = useSubagentAction(controls);
  const blocked = useCommandBlocked(!!action?.inlineStop, "Stop subagent");
  if (!action) return null;
  if (action.inlineStop) {
    return (
      <View style={styles.stop}>
        <StopButton
          accessibilityLabel={`Stop subagent · ${run.title}`}
          stopping={action.pending}
          connected={!blocked}
          onStop={action.submit}
        />
      </View>
    );
  }
  return (
    <View style={[styles.actions, action.expanded && styles.expanded]}>
      {action.review && (
        <Touchable
          feedback="opacity"
          accessibilityRole="button"
          accessibilityLabel={`${action.review} · ${run.title}`}
          accessibilityState={{ expanded: action.expanded }}
          onPress={action.toggle}
          style={styles.review}
        >
          <Icon name="triangle-alert" size={14} color="amberText" />
          <Text variant="footnote" tone="amber" style={styles.title}>
            {action.review}
          </Text>
          <Icon
            name={action.expanded ? "chevron-up" : "chevron-down"}
            size={14}
            color="secondaryLabel"
          />
        </Touchable>
      )}
      {action.expanded && (
        <>
          {action.issue ? (
            <Text variant="footnote" selectable tone="secondary" style={styles.message}>
              {action.issue}
            </Text>
          ) : null}
          {action.error && (
            <Text
              variant="footnote"
              selectable
              tone="red"
              style={styles.message}
              accessibilityLiveRegion="polite"
            >
              {action.error}
            </Text>
          )}
          {action.warning && (
            <Text variant="footnote" tone="amber" style={styles.message}>
              {action.warning}
            </Text>
          )}
          {action.label && (
            <Button
              command
              size="sm"
              variant="outline"
              accessibilityLabel={`${action.label} · ${run.title}`}
              accessibilityHint={action.warning ?? undefined}
              label={action.label}
              loading={action.pending}
              onPress={action.submit}
            />
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  dot: {
    position: "absolute",
    top: -4,
    right: -4,
    padding: 1,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.desktop.chatSurface,
  },
  details: { gap: theme.space.sm, padding: theme.space.md },
  section: { gap: theme.space.xs },
  line: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: theme.space.xs },
  title: { flex: 1, flexBasis: 120 },
  model: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    minHeight: theme.touchTarget,
  },
  value: { flexShrink: 1 },
  footer: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    gap: theme.space.sm,
    paddingTop: theme.space.sm,
    borderTopWidth: theme.hairline,
    borderTopColor: theme.desktop.border,
  },
  message: { alignSelf: "stretch" },
  stop: { minWidth: theme.touchTarget, alignItems: "center", justifyContent: "center" },
  review: {
    minHeight: theme.touchTarget,
    flexDirection: "row",
    alignSelf: "stretch",
    alignItems: "center",
    gap: theme.space.sm,
    borderTopWidth: theme.hairline,
    borderTopColor: theme.desktop.border,
  },
  expanded: { paddingBottom: theme.space.sm },
  actions: {
    width: "100%",
    alignItems: "flex-end",
    paddingHorizontal: theme.space.md,
    gap: theme.space.xs,
  },
}));
