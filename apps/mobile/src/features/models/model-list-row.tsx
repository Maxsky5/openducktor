import type { RunnerId } from "@openducktor/contracts";
import type { ModelListRow } from "@openducktor/frontend-core/models/model-list";
import { modelRowDetails } from "@openducktor/frontend-core/models/model-page-text";
import type { ModelsPage } from "@openducktor/frontend-core/models/use-models-page";
import type { ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { FavoriteStar } from "@/features/model-picker/favorite-star";
import { Badge } from "@/ui/badge";
import { useAppTheme } from "@/theme/app-theme-context";
import { RuntimeIcon } from "@/ui/brand-icons";
import { CollapseChevron } from "@/ui/collapse-chevron";
import { Toggle } from "@/ui/fields";
import { haptics } from "@/ui/haptics";
import { SkeletonFrame, TextPlaceholder } from "@/ui/placeholders";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { ModelExceptionsMenu } from "./model-exceptions-menu";
import type { LoadingItem, ModelGroupItem, ModelItem } from "./model-list-rows";

/** One provider: a row that opens its models, with a switch for all of them. */
export function ModelGroupRow({
  item,
  disabled,
  onOpen,
  onToggle,
}: {
  item: ModelGroupItem;
  /** True while a change cannot reach the host. */
  disabled: boolean;
  onOpen: (key: string) => void;
  onToggle: (rows: readonly ModelListRow[], enabled: boolean) => void;
}): ReactElement {
  const theme = useAppTheme();
  const { label, count, onlyOn, isOpen, enabled, rows, first, last } = item;
  return (
    <View style={[styles.cell, first && styles.first, last && styles.last]}>
      <View style={[styles.row, !first && styles.divided, isOpen && styles.openGroup]}>
        <Touchable
          feedback="highlight"
          onPress={() => onOpen(item.key)}
          accessibilityRole="button"
          accessibilityLabel={[label, onlyOn, count].filter(Boolean).join(", ")}
          accessibilityState={{ expanded: isOpen }}
          style={styles.group}
        >
          <CollapseChevron collapsed={!isOpen} colorValue={theme.colors.tertiaryLabel} />
          <RuntimeIcon runtimeKind={item.runtimeKind} size={ICON} />
          <View style={styles.groupText}>
            <Text weight="medium" numberOfLines={1}>
              {label}
            </Text>
            <Text variant="footnote" tone="tertiary" tabular numberOfLines={1}>
              {onlyOn ? `${count} · ${onlyOn}` : count}
            </Text>
          </View>
        </Touchable>
        <Touchable
          feedback="opacity"
          disabled={disabled}
          onPress={() => {
            haptics.selection();
            onToggle(rows, enabled !== true);
          }}
          accessibilityRole="checkbox"
          accessibilityLabel={`All models from ${label}`}
          accessibilityState={{ checked: enabled, disabled }}
          style={styles.toggle}
        >
          <Toggle value={enabled} />
        </Touchable>
      </View>
    </View>
  );
}

/** The place of a provider whose models load, in the size of its closed row. */
export function ModelListPlaceholder({ item }: { item: LoadingItem }): ReactElement {
  const { runtimeKind, label, first, last } = item;
  return (
    <View style={[styles.cell, first && styles.first, last && styles.last]}>
      <View style={[styles.row, !first && styles.divided]}>
        <SkeletonFrame label={label ? `Loading ${label} models` : "Loading models"}>
          <View style={[styles.group, styles.placeholder]}>
            {runtimeKind ? (
              <>
                <RuntimeIcon runtimeKind={runtimeKind} size={ICON} />
                <Text weight="medium">{label}</Text>
              </>
            ) : (
              <TextPlaceholder width={120} />
            )}
          </View>
        </SkeletonFrame>
      </View>
    </View>
  );
}

/** One model with its star, its switch, its exceptions and the defaults that use it. */
export function ModelListRowView({
  item,
  page,
  disabled,
  onToggle,
  onStar,
  onOpenRunner,
}: {
  item: ModelItem;
  page: Pick<ModelsPage, "runnerName">;
  /** True while a change cannot reach the host. */
  disabled: boolean;
  onToggle: (row: ModelListRow) => void;
  onStar: (row: ModelListRow) => void;
  onOpenRunner: (runnerId: RunnerId) => void;
}): ReactElement {
  const { row, showId, uses, first, last } = item;
  const { name, model, enabled, favorite } = row;
  const details = [...(showId ? [model.modelId] : []), ...modelRowDetails(row, page.runnerName)];
  return (
    <View style={[styles.cell, first && styles.first, last && styles.last]}>
      <View style={[styles.row, !first && styles.divided]}>
        <Touchable
          feedback="opacity"
          disabled={disabled}
          onPress={() => {
            haptics.selection();
            onStar(row);
          }}
          accessibilityRole="button"
          accessibilityLabel={`${favorite ? "Remove" : "Add"} ${name} ${favorite ? "from" : "to"} favorites`}
          style={styles.star}
        >
          <FavoriteStar filled={favorite} />
        </Touchable>
        <View style={styles.body}>
          <Text weight="medium" tone={enabled ? "label" : "tertiary"}>
            {name}
          </Text>
          {details.length ? (
            <Text variant="footnote" tone="tertiary">
              {details.join(" · ")}
            </Text>
          ) : null}
          {uses ? (
            <Text variant="footnote" tone="tertiary">
              {uses}
            </Text>
          ) : null}
          {row.isException ? <Badge label="Exception" style={styles.badge} /> : null}
          {row.exceptions.length ? (
            <View style={styles.badge}>
              <ModelExceptionsMenu
                exceptions={row.exceptions}
                modelName={name}
                page={page}
                onOpen={onOpenRunner}
              />
            </View>
          ) : null}
        </View>
        <Touchable
          feedback="opacity"
          disabled={disabled}
          onPress={() => {
            haptics.selection();
            onToggle(row);
          }}
          accessibilityRole="switch"
          accessibilityLabel={`${name} from ${item.groupLabel}`}
          accessibilityState={{ checked: enabled, disabled }}
          style={styles.toggle}
        >
          <Toggle value={enabled} />
        </Touchable>
      </View>
    </View>
  );
}

/** The sizes in the row of a provider and in the rows of its models. */
const CHEVRON = 14;
const ICON = 16;
const STAR = 44;

const styles = StyleSheet.create((theme) => ({
  group: {
    flex: 1,
    minWidth: 0,
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    paddingLeft: theme.space.lg,
  },
  groupText: { flex: 1, minWidth: 0 },
  openGroup: { backgroundColor: theme.colors.nestedFill },
  row: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
  },
  // Each cell draws the sides of one card, and the top or the bottom at the ends. The divider has
  // its own view: Android draws several translucent borders of one square view twice as thick.
  cell: {
    marginHorizontal: theme.layout.screenPadding,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: theme.desktop.border,
    borderCurve: "continuous",
    backgroundColor: theme.desktop.raised,
  },
  first: {
    borderTopWidth: 1,
    borderTopLeftRadius: theme.radius.md,
    borderTopRightRadius: theme.radius.md,
  },
  divided: { borderTopWidth: 1, borderColor: theme.desktop.border },
  last: {
    borderBottomWidth: 1,
    borderBottomLeftRadius: theme.radius.md,
    borderBottomRightRadius: theme.radius.md,
  },
  placeholder: { paddingLeft: theme.space.lg + CHEVRON + theme.space.sm },
  // The star is under the icon of the provider, and the name of the model under its name.
  star: {
    marginLeft: theme.space.lg + CHEVRON + theme.space.sm - (STAR - ICON) / 2,
    marginRight: theme.space.sm - (STAR - ICON) / 2,
    width: STAR,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  body: { flex: 1, minWidth: 0, gap: theme.space.xxs, paddingVertical: theme.space.sm },
  badge: { alignSelf: "flex-start", marginTop: theme.space.xs },
  toggle: {
    minHeight: 44,
    justifyContent: "center",
    paddingLeft: theme.space.md,
    paddingRight: theme.space.lg,
  },
}));
