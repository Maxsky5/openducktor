import { type PropsWithChildren, useState } from "react";
import { useCompactHeight } from "@/ui/window-metrics";
import { EffortField, SpeedField } from "@/features/model-picker/model-field";
import { modelSummary } from "@/features/model-picker/model-field-model";
import { ModelPickerSheet } from "@/features/model-picker/model-picker-sheet";
import {
  useTransferDialog,
  useRunnerTransfer,
  useTransferModels,
  type TransferModelProps,
  type TransferRuntime,
} from "@openducktor/frontend-core/queries/runner-transfer";
import type { TransferOwner } from "@openducktor/contracts";
import { View } from "react-native";
import Svg, { Circle, Defs, G, Path, Pattern, Rect } from "react-native-svg";
import { StyleSheet } from "react-native-unistyles";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { ListRow, ListSection } from "@/ui/surfaces";
import { Callout } from "@/ui/callout";
import { CollapseChevron } from "@/ui/collapse-chevron";
import { FormField, MenuSelect, SelectTrigger } from "@/ui/form-rows";
import { LoaderSpinner } from "@/ui/loader-spinner";
import { Button } from "@/ui/button";
import { Text } from "@/ui/text";
import { Icon } from "@/ui/icon";
import { WorkspaceTile } from "@/features/workspaces/workspace-tile";
import { useCopyTaskId } from "@/features/tasks/presentation/use-copy-task-id";
import { RunnerIcon } from "./runner-field";
import { RuntimeIcon } from "@/ui/brand-icons";
import { IconButton } from "@/ui/icon-button";
import { Touchable } from "@/ui/touchable";
import { useClipboardCopy } from "@/platform/use-clipboard-copy";
import { useAppTheme } from "@/theme/app-theme-context";
import { withAlpha } from "@/theme/color-alpha";

type Transfer = ReturnType<typeof useRunnerTransfer>;

const actionIcons = {
  start: "arrow-right",
  cancel: "x",
  stop: "stop",
  retry_cleanup: "rotate-ccw",
} as const;

function RunnerRoute({ transfer }: { transfer: Transfer }) {
  const {
    summary: { from, to },
    targets,
    busy,
    pending,
    target,
    changeDestination,
  } = transfer;
  if (!from) return null;
  const source = <RunnerCard label="From" runner={from} />;
  if (!to) {
    return (
      <View>
        {transfer.completed ? <Callout tone="success" title={`Moved to ${from.name}`} /> : source}
        <View style={styles.fullWidth}>
          <ListSection title={transfer.completed ? "Move again" : "Destination runner"}>
            {targets.map(({ value, label, status, disabled, description }) => (
              <ListRow
                key={value}
                title={wrapAtSeparators(label)}
                accessibilityLabel={label}
                accessory={disabled ? "none" : "chevron"}
                leading={<RunnerIcon status={status} size={16} />}
                accessibilityHint={description || undefined}
                meta={
                  description ? (
                    <Text variant="footnote" tone="amber">
                      {description}
                    </Text>
                  ) : undefined
                }
                disabled={disabled || busy || transfer.checking}
                dimWhenDisabled={!description}
                onPress={() => target(value)}
              />
            ))}
          </ListSection>
        </View>
      </View>
    );
  }
  return (
    <>
      <View style={styles.graph}>
        <DotGrid />
        {source}
        <MoveEdge />
        <RunnerCard label="To" runner={to}>
          {!pending && targets.length > 1 && (
            <Button
              size="sm"
              variant="outline"
              label="Change"
              accessibilityLabel="Change destination"
              disabled={busy}
              onPress={changeDestination}
            />
          )}
        </RunnerCard>
      </View>
      {!pending && transfer.runtimes.length > 0 && (
        <View style={styles.runtimes}>
          {transfer.runtimes.map((runtime) => (
            <RuntimeModels key={runtime.sourceProfileId} transfer={transfer} runtime={runtime} />
          ))}
        </View>
      )}
    </>
  );
}

/** One drawing repeats the dot. Its fixed width keeps the grid centered in each sheet width. */
function DotGrid() {
  const theme = useAppTheme();
  return (
    <View style={styles.grid} pointerEvents="none">
      <Svg width={608} height="100%">
        <Defs>
          <Pattern id="dots" width={16} height={16} patternUnits="userSpaceOnUse">
            <Circle cx={8} cy={8} r={0.75} fill={withAlpha(theme.desktop.mutedForeground, 0.4)} />
          </Pattern>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#dots)" />
      </Svg>
    </View>
  );
}

/** The link between the cards. Its ports sit on their edges, and the arrow stays clear of both. */
function MoveEdge() {
  const { tint, surface } = useAppTheme().colors;
  return (
    <View style={styles.edge} pointerEvents="none">
      <Svg width={12} height={52} viewBox="0 0 12 52">
        <G fill={tint} stroke={tint} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
          <Circle cx={6} cy={6} r={4.5} />
          <Path d="M6 16v13M2 29.5h8L6 36z" />
          <Circle cx={6} cy={46} r={4.5} fill={surface} />
        </G>
      </Svg>
    </View>
  );
}

/**
 * Android does not wrap after a hyphen, so it cuts a long name inside a word. A zero-width space
 * after each separator gives it a place to wrap. Use it only for drawn text, not for labels.
 */
const wrapAtSeparators = (name: string) => name.replace(/[-_./](?=.)/g, "$&\u200B");

/** One runner of the move. */
function RunnerCard({
  label,
  runner: { name, status, statusLabel },
  children,
}: PropsWithChildren<{
  label: string;
  runner: NonNullable<Transfer["summary"]["from"]>;
}>) {
  return (
    <View style={styles.card}>
      <View
        style={[styles.identified, styles.flex]}
        accessible
        accessibilityLabel={[`${label} ${name}`, statusLabel].filter(Boolean).join(", ")}
      >
        <RunnerIcon status={status} size={ROUTE_ICON} />
        <View style={styles.flex}>
          <Text variant="footnote" tone="secondary">
            {label}
          </Text>
          <Text weight="medium" tone={status && status !== "online" ? "amber" : "label"}>
            {wrapAtSeparators(name)}
          </Text>
        </View>
      </View>
      {children}
    </View>
  );
}

/** The models that continue in one runtime profile. The icon shows the runtime. */
function RuntimeModels({ transfer, runtime }: { transfer: Transfer; runtime: TransferRuntime }) {
  const { review, choice: move, busy, replace } = transfer;
  const { kind, models, profile, choice, sourceProfileId, editable } = runtime;
  return (
    <View style={styles.runtime}>
      <View
        style={styles.identified}
        accessible
        accessibilityLabel={[runtime.runtime, ...models, profile].join(", ")}
      >
        <View style={styles.runtimeIcon}>
          <RuntimeIcon runtimeKind={kind} />
        </View>
        <View style={styles.flex}>
          {models.map((model) => (
            <Text key={model} weight="medium">
              {model}
            </Text>
          ))}
          {models.length > 0 ? (
            <Text variant="footnote" tone="secondary">
              {profile}
            </Text>
          ) : (
            <Text weight="medium">{profile}</Text>
          )}
        </View>
      </View>
      {choice && (
        <MenuSelect
          title={`${runtime.runtime} profile`}
          choices={choice.options}
          selected={choice.selectedId}
          placeholder="Choose a profile"
          disabled={busy}
          onSelect={(targetProfileId) =>
            transfer.profile({ kind, sourceProfileId, targetProfileId })
          }
        />
      )}
      {review &&
        move.targetRunnerId &&
        editable.map((row) => (
          <ReplacementModel
            key={row.memberId}
            review={review}
            row={row}
            runnerId={move.targetRunnerId!}
            replace={replace}
          />
        ))}
    </View>
  );
}

function ReplacementModel(props: TransferModelProps) {
  const { runtimes, favoriteState, selection, choose, effort, speed, label, error } =
    useTransferModels(props);
  const [visible, show] = useState(false);
  if (error) {
    return (
      <FormField label={label}>
        <Callout tone="destructive" message={error} />
      </FormField>
    );
  }
  const { title, runtimeKind } = modelSummary(runtimes, selection);
  const caption = title ?? "Model";
  return (
    <>
      <FormField label={label}>
        <SelectTrigger
          value={title}
          placeholder="Choose a model"
          leading={runtimeKind ? <RuntimeIcon runtimeKind={runtimeKind} /> : undefined}
          icon="cpu"
          accessibilityLabel={label}
          accessibilityHint="Opens the models of the destination."
          onPress={() => show(true)}
        />
        <ModelPickerSheet
          visible={visible}
          runnerId={props.runnerId}
          runtimes={runtimes}
          selection={selection}
          favorites={favoriteState.favorites}
          onChoose={(value) => {
            show(false);
            choose(value);
          }}
          onClose={() => show(false)}
        />
      </FormField>
      {effort.options.length > 0 && (
        <EffortField
          effort={{ ...effort, placeholder: "Select effort", caption, disabled: false }}
        />
      )}
      <SpeedField control={speed} caption={caption} />
    </>
  );
}

/** The full folders of the move. They stay closed, because the runner names tell the route. */
function FolderPaths({ folders }: Pick<Transfer["summary"], "folders">) {
  const theme = useAppTheme();
  const { copyText } = useClipboardCopy();
  const [open, setOpen] = useState(false);
  if (!folders.length) return null;
  return (
    <View>
      <Touchable
        feedback="opacity"
        style={styles.disclosure}
        accessibilityRole="button"
        accessibilityLabel="Folder paths"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
      >
        <CollapseChevron collapsed={!open} colorValue={theme.colors.secondaryLabel} />
        <Text variant="subhead" weight="medium" tone="secondary">
          Folder paths
        </Text>
      </Touchable>
      {open &&
        folders.map(({ side, runner, path }) => (
          <View key={side} style={styles.folder}>
            <View style={styles.flex}>
              <Text variant="footnote" tone="secondary" accessibilityLabel={runner}>
                {wrapAtSeparators(runner)}
              </Text>
              <Text variant="monoSmall" selectable>
                {path}
              </Text>
            </View>
            <IconButton
              icon="copy"
              size={16}
              color="secondaryLabel"
              accessibilityLabel={`Copy ${side} path`}
              onPress={() =>
                void copyText(path, { copied: "Path copied", failed: "Could not copy path" })
              }
            />
          </View>
        ))}
    </View>
  );
}

function MoveSummary({ summary, move }: Pick<Transfer, "summary" | "move">) {
  return (
    <>
      {summary.notices.map((notice) => (
        <Callout key={notice.title + notice.message} {...notice} />
      ))}
      {move?.actionOutput && (
        <Text variant="monoSmall" selectable>
          {move.actionOutput}
        </Text>
      )}
      {move?.active.map((item) => (
        <View key={item.itemId}>
          <Text>{item.label}</Text>
          {item.error && <Text tone="red">{item.error}</Text>}
        </View>
      ))}
      {move?.held.map((item) => (
        <Text key={item.id}>
          {item.label} · {item.reason}
        </Text>
      ))}
    </>
  );
}

function TransferIdentity({ transfer }: { transfer: Transfer }) {
  const { title, subject, workspace, checking, fromSideChat, scope } = transfer;
  const copyTaskId = useCopyTaskId();
  return (
    <View style={styles.identity}>
      {workspace && <WorkspaceTile workspace={workspace} size="md" />}
      <View style={styles.flex}>
        <View style={styles.row}>
          {subject.kind === "workspace_session" && (
            <Icon name="message-square" size={16} color="secondaryLabel" />
          )}
          <Text variant="headline" style={styles.flex} numberOfLines={2} accessibilityRole="header">
            {title}
          </Text>
          {checking && <LoaderSpinner size={14} />}
        </View>
        <View style={styles.metadata}>
          <Text variant="footnote" tone="secondary" numberOfLines={1} style={styles.name}>
            {workspace?.workspaceName ?? subject.workspaceId}
          </Text>
          {subject.kind === "task" && (
            <>
              <Touchable
                feedback="opacity"
                accessibilityRole="button"
                accessibilityLabel={`Copy task ID ${subject.taskId}`}
                onPress={() => copyTaskId(subject.taskId)}
                style={styles.id}
                hitSlop={{ top: 8, bottom: 8 }}
              >
                <Text variant="monoSmall" tone="secondary" numberOfLines={1} style={styles.name}>
                  {subject.taskId}
                </Text>
                <Icon name="copy" size={12} color="secondaryLabel" />
              </Touchable>
              {scope && (
                <Text variant="footnote" tone="secondary">
                  {scope}
                </Text>
              )}
            </>
          )}
        </View>
        {fromSideChat && (
          <Text variant="footnote" tone="secondary">
            {transfer.description}
          </Text>
        )}
      </View>
    </View>
  );
}

function TransferBody({
  owner,
  close,
  dismiss,
  visible,
}: {
  owner: TransferOwner;
  close: () => void;
  dismiss: () => void;
  visible: boolean;
}) {
  const transfer = useRunnerTransfer(owner);
  const compact = useCompactHeight();
  const { pending, summary, move, actions, error, loading, submitting, busy, retry, act } =
    transfer;
  const footer = actions.filter((action) => !action.itemId);
  const actionButton = (item: Transfer["actions"][number]) => (
    <Button
      key={item.itemId ?? item.action}
      command
      size="lg"
      fill
      icon={actionIcons[item.action]}
      variant={item.action === "stop" ? "warning" : item.action === "cancel" ? "outline" : "filled"}
      loading={submitting?.action === item.action && submitting.itemId === item.itemId}
      disabled={item.disabled || busy}
      label={item.label}
      onPress={() => act(item)}
    />
  );
  return (
    <InPlaceSheet
      separateIOSWindow
      closeControl="icon"
      visible={visible}
      title={transfer.heading}
      androidBottomSheet
      background="surface"
      onClose={close}
      onDismiss={dismiss}
      loading={loading}
      loadingLabel="Checking runners and sessions…"
      intro={transfer.title && <TransferIdentity transfer={transfer} />}
      footer={
        !compact &&
        footer.length > 0 && <View style={styles.footer}>{footer.map(actionButton)}</View>
      }
    >
      <RunnerRoute transfer={transfer} />
      <MoveSummary summary={summary} move={move} />
      {actions.filter((action) => action.itemId).map(actionButton)}
      {error && <Callout tone={transfer.errorTone} message={error} />}
      {error && !pending && (
        <Button icon="rotate-ccw" label="Review again" variant="outline" onPress={retry} />
      )}
      <FolderPaths folders={summary.folders} />
      {compact && footer.map(actionButton)}
    </InPlaceSheet>
  );
}
export function RunnerTransferDialog() {
  const { owner, visible, close, dismiss } = useTransferDialog();
  return owner ? (
    <TransferBody
      key={JSON.stringify(owner)}
      owner={owner}
      visible={!!visible}
      close={close}
      dismiss={dismiss}
    />
  ) : null;
}

const ROUTE_ICON = 18;

const styles = StyleSheet.create((theme) => ({
  flex: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: theme.space.sm },
  graph: {
    padding: theme.space.md,
    borderWidth: theme.hairline,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    backgroundColor: theme.colors.insetFill,
  },
  grid: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    overflow: "hidden",
  },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.md,
    padding: theme.space.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    backgroundColor: theme.colors.surface,
    boxShadow: theme.shadows.card,
  },
  // The ports overlap the cards, so the link draws above both.
  edge: { zIndex: 1, alignItems: "center", marginVertical: -6 },
  identified: { flexDirection: "row", alignItems: "center", gap: 10 },
  runtimes: {
    gap: theme.space.lg,
    paddingHorizontal: theme.space.lg,
    paddingVertical: theme.space.md,
    borderWidth: theme.hairline,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
  },
  runtime: { gap: theme.space.md },
  runtimeIcon: { width: ROUTE_ICON, alignItems: "center" },
  disclosure: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    minHeight: theme.touchTarget,
  },
  folder: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    paddingLeft: theme.space.lg + theme.space.sm,
    paddingBottom: theme.space.sm,
  },
  identity: { flexDirection: "row", alignItems: "flex-start", gap: theme.space.md },
  metadata: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: theme.space.md,
    rowGap: theme.space.xs,
    paddingTop: theme.space.xs,
  },
  id: { flexDirection: "row", alignItems: "center", gap: theme.space.xs, maxWidth: "100%" },
  name: { flexShrink: 1 },
  fullWidth: { marginHorizontal: -theme.layout.screenPadding },
  footer: { flex: 1, gap: theme.space.sm },
}));
