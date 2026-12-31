import {
  Children,
  createContext,
  isValidElement,
  type PropsWithChildren,
  type ReactElement,
  type ReactNode,
  use,
} from "react";
import { type DimensionValue, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Icon, type IconName } from "./icon";
import { TextPlaceholder } from "./placeholders";
import { Text, type TextVariant } from "./text";
import { Touchable } from "./touchable";

/** The label above a group, as the desktop section labels ("WORKSPACE"). */
export function SectionHeader({
  title,
  trailing,
  first = false,
}: {
  title: string;
  trailing?: ReactNode;
  /** The first header of a screen needs less space above it. */
  first?: boolean;
}): ReactElement {
  styles.useVariants({ first });
  return (
    <View style={styles.sectionHeader} accessibilityRole="header">
      <Text variant="caption2" tone="tertiary" overline numberOfLines={1} style={styles.flex}>
        {title}
      </Text>
      {trailing}
    </View>
  );
}

/** The text under a group, such as an explanation of the rows. */
export function SectionFooter({ text }: { text: string }): ReactElement {
  return (
    <Text variant="footnote" tone="tertiary" style={styles.sectionFooter}>
      {text}
    </Text>
  );
}

/** True for the first row of a section, and null for a row outside a section. */
const FirstRowContext = createContext<boolean | null>(null);

/** A group of rows in one card. Each row draws its separator from its position in the group. */
export function ListSection({
  title,
  footer,
  trailing,
  first = false,
  children,
}: PropsWithChildren<{
  title: string;
  footer?: string | null | undefined;
  trailing?: ReactNode;
  first?: boolean;
}>): ReactElement {
  // Each row is an element. `Children.toArray` gives it a key, which keeps the row mounted when a
  // row before it goes away.
  const rows = Children.toArray(children).filter(isValidElement);
  return (
    <View>
      <SectionHeader title={title} trailing={trailing} first={first} />
      <View style={styles.group}>
        {rows.map((row, index) => (
          <FirstRowContext key={row.key} value={index === 0}>
            {row}
          </FirstRowContext>
        ))}
      </View>
      {footer ? <SectionFooter text={footer} /> : null}
    </View>
  );
}

export type ListRowProps = {
  title: string;
  subtitle?: string | null | undefined;
  /** Extra detail under the subtitle, such as a status line. */
  meta?: ReactNode | undefined;
  /** An icon in a small tinted tile. */
  icon?: IconName | undefined;
  leading?: ReactNode | undefined;
  trailing?: ReactNode | undefined;
  disabled?: boolean | undefined;
  dimWhenDisabled?: boolean | undefined;
  /** `chevron` for a row that opens a screen. */
  accessory: "chevron" | "none";
  onPress: () => void;
  accessibilityLabel?: string | undefined;
  accessibilityHint?: string | undefined;
  /** Shows the check of a selected choice. */
  selected?: boolean | undefined;
  titleLines?: number | undefined;
};

/** A row of a list section. Outside a section it is a plain row on the screen background. */
export function ListRow({
  title,
  subtitle,
  meta,
  icon,
  leading,
  trailing,
  accessory,
  onPress,
  accessibilityLabel,
  accessibilityHint,
  disabled = false,
  dimWhenDisabled,
  selected = false,
  titleLines = 2,
}: ListRowProps): ReactElement {
  const isPlain = use(FirstRowContext) === null;
  return (
    <Touchable
      feedback="highlight"
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityHint={accessibilityHint}
      disabled={disabled}
      dimWhenDisabled={dimWhenDisabled}
      accessibilityState={{ selected, disabled }}
      style={[styles.row, isPlain && styles.plainRow]}
    >
      <RowSeparator inset={icon !== undefined || leading !== undefined} />
      {icon ? (
        <View style={styles.iconTile}>
          <Icon name={icon} size={16} color="tint" />
        </View>
      ) : null}
      {leading ? <View style={styles.leading}>{leading}</View> : null}
      <View style={styles.body}>
        <Text weight="medium" numberOfLines={titleLines}>
          {title}
        </Text>
        {subtitle ? (
          <Text variant="subhead" tone="tertiary" numberOfLines={2}>
            {subtitle}
          </Text>
        ) : null}
        {meta}
      </View>
      {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
      {accessory === "chevron" ? (
        <Icon name="chevron-right" size={16} color="quaternaryLabel" />
      ) : null}
      {selected ? <Icon name="check" size={18} color="tint" /> : null}
    </Touchable>
  );
}

/**
 * A list row for a first load: the leading tile, and bars in place of the title and of one line
 * under it. It uses the row styles, so the loaded row takes its exact place. Put it in the
 * `ListSection` of the rows.
 */
export function ListRowPlaceholder({
  leadingSize,
  titleWidth,
  detail,
}: {
  /** The size of the leading tile of the loaded row, or nothing for a row without one. */
  leadingSize?: number | undefined;
  titleWidth: DimensionValue;
  /** A line under the title, such as a subtitle or a path. */
  detail?: { variant: TextVariant; width: DimensionValue } | undefined;
}): ReactElement {
  return (
    <View style={styles.row}>
      <RowSeparator inset={leadingSize !== undefined} />
      {leadingSize === undefined ? null : (
        <View style={styles.leading}>
          <View style={styles.placeholderTile(leadingSize)} />
        </View>
      )}
      <View style={styles.body}>
        <TextPlaceholder width={titleWidth} />
        {detail ? <TextPlaceholder variant={detail.variant} width={detail.width} /> : null}
      </View>
    </View>
  );
}

/** The hairline above each row of a section but the first. A leading item insets it. */
function RowSeparator({ inset }: { inset: boolean }): ReactElement | null {
  if (use(FirstRowContext) !== false) return null;
  return <View style={[styles.separator, inset && styles.separatorInset]} />;
}

const styles = StyleSheet.create((theme) => ({
  flex: { flex: 1 },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.space.sm,
    paddingHorizontal: theme.layout.screenPadding + 4,
    paddingBottom: theme.space.sm,
    variants: {
      first: {
        true: { paddingTop: theme.space.lg },
        false: { paddingTop: theme.space.xxl },
      },
    },
  },
  sectionFooter: {
    paddingHorizontal: theme.layout.screenPadding + 4,
    paddingTop: theme.space.sm,
  },
  group: {
    marginHorizontal: theme.layout.screenPadding,
    borderRadius: theme.radius.xl,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.colors.border,
    overflow: "hidden",
    backgroundColor: theme.colors.surface,
    boxShadow: theme.shadows.card,
  },
  row: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.md,
    paddingHorizontal: theme.space.lg,
    paddingVertical: theme.space.md,
    backgroundColor: theme.colors.surface,
  },
  plainRow: { backgroundColor: theme.colors.background },
  separator: {
    position: "absolute",
    top: 0,
    right: 0,
    left: theme.space.lg,
    height: theme.hairline,
    backgroundColor: theme.colors.separator,
  },
  separatorInset: { left: theme.space.lg + 32 + theme.space.md },
  iconTile: {
    width: 32,
    height: 32,
    borderRadius: theme.radius.md,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.tintSoft,
  },
  leading: { alignItems: "center", justifyContent: "center" },
  body: { flex: 1, gap: 2 },
  placeholderTile: (size: number) => ({
    width: size,
    height: size,
    borderRadius: theme.radius.sm,
    borderCurve: "continuous",
    backgroundColor: theme.colors.fill,
  }),
  trailing: { alignItems: "flex-end", justifyContent: "center", gap: theme.space.xs },
}));
