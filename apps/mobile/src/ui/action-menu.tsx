import type { WorkflowIcon } from "@openducktor/contracts";
import {
  Fragment,
  type PropsWithChildren,
  type ReactElement,
  type RefObject,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Platform, type ScaledSize, View } from "react-native";
import { ScrollView } from "react-native-gesture-handler";
import type { EdgeInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import { useOptionalCommandGate } from "@/host-session/active-session-context";
import { useAppTheme } from "@/theme/app-theme-context";
import { AnchoredPopover, useAnchoredPopover } from "./anchored-popover";
import { RoleIcon } from "./brand-icons";
import { Icon } from "./icon";
import type { IconName } from "./icon-names";
import { MenuTriggerContext } from "./menu-trigger-context";
import {
  MENU_CARD_PADDING,
  MENU_COLUMN_WIDTH,
  MENU_ITEM_HEIGHT,
  menuColumnCount,
  splitMenuColumns,
} from "./menu-columns";
import { Text } from "./text";
import { Touchable } from "./touchable";
import { POPOVER_EDGE } from "./popover-placement";
import { useAnnounce } from "./use-announce";

export type ActionMenuItem<Id extends string = string> = {
  id: Id;
  title: string;
  leading?: ReactElement | undefined;
  accessibilityLabel?: string | undefined;
  icon?: IconName | undefined;
  /** A Workflow Role whose icon replaces `icon`, as on the desktop role actions. */
  role?: WorkflowIcon | undefined;
  destructive?: boolean | undefined;
  disabled?: boolean | undefined;
  /** A second line under the title, such as the date of a document. */
  detail?: string | undefined;
  /** True when `detail` is a path. A long path keeps both ends, so two paths stay apart. */
  detailIsPath?: boolean | undefined;
  /** Shows a check mark, for a choice menu. */
  checked?: boolean | undefined;
  /** True when the action sends a host command; it then follows the command gate. */
  command?: boolean | undefined;
  /**
   * The choices of a desktop submenu. A tap shows them in place of the items, in the same card.
   * `items` runs at that moment, so choices that name a time are current.
   */
  submenu?: { title: string; items: () => readonly ActionMenuItem<Id>[] } | undefined;
};

/** Opens a menu from code, such as from the long press of a row. */
export type ActionMenuHandle = { show: (submenuId?: string) => void };

/** The line heights of an item title, a detail line, and the menu title at the default text size. */
const TITLE_LINE = 22;
const DETAIL_LINE = 18;
const HEADING_LINE = 16;

/**
 * The desktop dropdown menu: a white card with an outline and a shadow, Lucide icons, and the
 * brand type, anchored to its trigger. A visible control opens it, so every action stays
 * reachable without a gesture. Rows can also open it with a long press.
 */
export function ActionMenu<Id extends string = string>({
  title,
  titleDetail,
  items,
  onSelect,
  disabled = false,
  openOnLongPress = false,
  runImmediately = false,
  fill = false,
  menuRef,
  ownerKey,
  onOpenChange,
  children,
}: PropsWithChildren<{
  title?: string | undefined;
  /** Up to two lines of context below the menu title. */
  titleDetail?: ReactElement | undefined;
  items: readonly ActionMenuItem<Id>[];
  onSelect: (id: Id) => void;
  /**
   * Disables opening the menu from the trigger or `menuRef` while keeping the trigger mounted and
   * letting an already-open menu finish cleanly.
   */
  disabled?: boolean | undefined;
  openOnLongPress?: boolean;
  /**
   * Run `onSelect` immediately when an item is chosen instead of waiting for iOS modal dismissal.
   * Use for actions that do not present another native modal or picker, so an unmount during the
   * close fade cannot drop the chosen action.
   */
  runImmediately?: boolean | undefined;
  /** Stretches the trigger to the width of its container, such as a full-width form row. */
  fill?: boolean | undefined;
  /** Opens the menu from code, such as from the long press of a row that has its own press. */
  menuRef?: RefObject<ActionMenuHandle | null> | undefined;
  /** A recycled row changes this key to discard the previous entry's menu. */
  ownerKey?: string;
  /** Tells when the menu opens and closes, so the owner loads the data of an item only then. */
  onOpenChange?: ((open: boolean) => void) | undefined;
}>): ReactElement {
  const gate = useOptionalCommandGate();
  const commandsBlocked = gate !== null && !gate.open;
  const triggerDisabled = disabled || items.length === 0;
  const { trigger, show, view } = useAnchoredPopover(
    (screen, insets) => menuLayout(items, title, titleDetail, screen, insets).size,
    onOpenChange,
    ownerKey,
  );
  const { close } = view;
  const [initialSubmenu, setInitialSubmenu] = useState<ActionMenuItem<Id>["submenu"]>();
  const open = useCallback(() => {
    setInitialSubmenu(undefined);
    show();
  }, [show]);
  useImperativeHandle(
    menuRef,
    () => ({
      show: (submenuId) => {
        if (triggerDisabled) return;
        if (submenuId === undefined) return open();
        const item = items.find((candidate) => candidate.id === submenuId);
        if (!item?.submenu || item.disabled || (item.command && commandsBlocked)) return;
        setInitialSubmenu(item.submenu);
        show();
      },
    }),
    [commandsBlocked, items, open, show, triggerDisabled],
  );

  // On iOS, default choices run after the menu closes so they can open a dialog or native picker.
  // On Android, `useAnchoredPopover`'s `close(after)` runs the action right after starting the fade.
  const choose = (id: Id) => {
    if (runImmediately) {
      close();
      onSelect(id);
      return;
    }
    close(() => onSelect(id));
  };
  const triggerValue = useMemo(
    () => (triggerDisabled ? null : { open, onLongPress: openOnLongPress }),
    [openOnLongPress, open, triggerDisabled],
  );

  return (
    <View ref={trigger} collapsable={false} style={fill ? styles.fill : null}>
      <MenuTriggerContext value={triggerValue}>{children}</MenuTriggerContext>
      <AnchoredPopover popover={view} accessibilityRole="menu" accessibilityLabel={title}>
        {({ screen, insets }) => (
          <MenuTriggerContext value={null}>
            <MenuCard
              initialSubmenu={initialSubmenu}
              title={title}
              titleDetail={titleDetail}
              items={items}
              screen={screen}
              insets={insets}
              commandsBlocked={commandsBlocked}
              onChoose={choose}
            />
          </MenuTriggerContext>
        )}
      </AnchoredPopover>
    </View>
  );
}

/**
 * The columns of a menu and the size of its card, for the window and safe area at the time it
 * opens. Only the text lines grow with the system text size. The height estimate chooses the side
 * of the trigger; above it, the menu sits on the trigger whatever its real height is.
 */
const menuLayout = <Id extends string>(
  items: readonly ActionMenuItem<Id>[],
  title: string | undefined,
  titleDetail: ReactElement | undefined,
  screen: ScaledSize,
  insets: EdgeInsets,
) => {
  const scale = Math.max(1, screen.fontScale);
  const itemHeight = (item: ActionMenuItem<Id>): number =>
    Math.max(MENU_ITEM_HEIGHT, TITLE_LINE * scale + 10) + (item.detail ? DETAIL_LINE * scale : 0);
  const headingHeight =
    (title ? HEADING_LINE * scale + 18 : 0) + (titleDetail ? 2 * DETAIL_LINE * scale + 4 : 0);
  const ordered = orderMenuItems(items);
  const window = {
    width: screen.width - insets.left - insets.right,
    height: screen.height - insets.top - insets.bottom,
  };
  const columnWidth = Math.min(MENU_COLUMN_WIDTH * scale, window.width - 2 * POPOVER_EDGE);
  const columnCount = menuColumnCount({
    itemsHeight: ordered.reduce((sum, item) => sum + itemHeight(item), 0),
    headingHeight,
    window,
    columnWidth,
  });
  const columns = splitMenuColumns(ordered, columnCount);
  const tallestColumn = Math.max(
    0,
    ...columns.map((column) => column.reduce((sum, item) => sum + itemHeight(item), 0)),
  );
  return {
    columns,
    size: {
      width: columnWidth * columns.length,
      height: tallestColumn + headingHeight + 2 * MENU_CARD_PADDING,
    },
  };
};

/** The card of an open menu. It mounts only while the menu is open. */
function MenuCard<Id extends string>({
  initialSubmenu,
  title,
  titleDetail,
  items,
  screen,
  insets,
  commandsBlocked,
  onChoose,
}: {
  initialSubmenu: ActionMenuItem<Id>["submenu"];
  title: string | undefined;
  titleDetail: ReactElement | undefined;
  items: readonly ActionMenuItem<Id>[];
  screen: ScaledSize;
  insets: EdgeInsets;
  commandsBlocked: boolean;
  onChoose: (id: Id) => void;
}): ReactElement {
  const { columns: menuColumns } = menuLayout(items, title, titleDetail, screen, insets);
  // The card keeps its place and width when it shows a submenu, so the submenu uses its columns.
  const [submenu, setSubmenu] = useState<{
    title: string;
    items: readonly ActionMenuItem<Id>[];
  } | null>(() =>
    initialSubmenu ? { title: initialSubmenu.title, items: initialSubmenu.items() } : null,
  );
  const columns = submenu
    ? splitMenuColumns(orderMenuItems(submenu.items), menuColumns.length)
    : menuColumns;
  useAnnounce(submenu?.title);
  // One open menu commits at most one choice, so a second tap during the close fade is ignored.
  const chosenRef = useRef(false);
  const chooseOnce = (item: ActionMenuItem<Id>): void => {
    if (chosenRef.current) return;
    if (item.submenu) {
      setSubmenu({ title: item.submenu.title, items: item.submenu.items() });
      return;
    }
    chosenRef.current = true;
    onChoose(item.id);
  };
  const theme = useAppTheme();
  return (
    <View style={styles.content}>
      {submenu ? (
        // The submenu title goes back to the items, as the back control of a native submenu.
        <Touchable
          feedback="highlight"
          onPress={() => setSubmenu(null)}
          radius={theme.radius.md}
          accessibilityRole="button"
          accessibilityLabel={`Back, ${submenu.title}`}
          style={styles.back}
        >
          <Icon name="chevron-left" size={15} colorValue={theme.colors.tertiaryLabel} />
          <Text variant="caption2" tone="tertiary" overline numberOfLines={1}>
            {submenu.title}
          </Text>
        </Touchable>
      ) : title ? (
        <View style={styles.title}>
          <Text variant="caption2" tone="tertiary" overline numberOfLines={1}>
            {title}
          </Text>
          {titleDetail}
        </View>
      ) : null}
      {/* A menu taller than the space beside its trigger, such as a long session history, scrolls. */}
      <ScrollView
        style={styles.items}
        bounces={false}
        keyboardShouldPersistTaps="always"
        delaysChildPressedState={Platform.OS !== "android"}
        showsVerticalScrollIndicator
      >
        <View style={styles.columns}>
          {columns.map((column) => (
            <View key={`${submenu ? "submenu" : "menu"}:${column[0]?.id}`} style={styles.column}>
              <MenuItems items={column} commandsBlocked={commandsBlocked} onChoose={chooseOnce} />
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

/** Destructive actions always close the menu, in their own group, as on desktop. */
const orderMenuItems = <Id extends string>(
  items: readonly ActionMenuItem<Id>[],
): ActionMenuItem<Id>[] => [
  ...items.filter((item) => item.destructive !== true),
  ...items.filter((item) => item.destructive === true),
];

/**
 * The rows of one menu column. They mount when the menu opens, so they read the current theme: a
 * mounted component that never read a color keeps the theme of its first render.
 */
function MenuItems<Id extends string>({
  items,
  commandsBlocked,
  onChoose,
}: {
  items: readonly ActionMenuItem<Id>[];
  commandsBlocked: boolean;
  onChoose: (item: ActionMenuItem<Id>) => void;
}): ReactElement {
  const theme = useAppTheme();
  return (
    <>
      {items.map((item, index) => {
        const disabled = (item.disabled ?? false) || ((item.command ?? false) && commandsBlocked);
        const previous = items[index - 1];
        // Destructive actions sit in their own group at the end.
        const divides =
          item.destructive === true && previous !== undefined && previous.destructive !== true;
        const color = item.destructive ? theme.colors.redText : theme.colors.label;
        return (
          <Fragment key={item.id}>
            {divides ? <View style={styles.divider} /> : null}
            <Touchable
              feedback="highlight"
              onPress={() => onChoose(item)}
              disabled={disabled}
              radius={theme.radius.md}
              accessibilityRole="menuitem"
              accessibilityLabel={
                item.accessibilityLabel ??
                (item.detail ? `${item.title}, ${item.detail}` : item.title)
              }
              accessibilityState={{ disabled, checked: item.checked }}
              style={styles.item}
            >
              {item.leading ??
                (item.role ? (
                  <RoleIcon
                    hint={item.role}
                    size={17}
                    color={item.destructive ? color : theme.colors.secondaryLabel}
                  />
                ) : item.icon ? (
                  <Icon
                    name={item.icon}
                    size={17}
                    colorValue={item.destructive ? color : theme.colors.secondaryLabel}
                  />
                ) : null)}
              <View style={styles.itemText}>
                <Text variant="body" weight="medium" numberOfLines={2} style={{ color }}>
                  {item.title}
                </Text>
                {item.detail ? (
                  <Text
                    variant="footnote"
                    tone="secondary"
                    numberOfLines={1}
                    ellipsizeMode={item.detailIsPath ? "middle" : "tail"}
                  >
                    {item.detail}
                  </Text>
                ) : null}
              </View>
              {item.checked ? <Icon name="check" size={17} color="tint" /> : null}
              {item.submenu ? (
                <Icon name="chevron-right" size={17} colorValue={theme.colors.tertiaryLabel} />
              ) : null}
            </Touchable>
          </Fragment>
        );
      })}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  fill: { alignSelf: "stretch" },
  content: { flexShrink: 1, padding: MENU_CARD_PADDING },
  items: { flexGrow: 0, flexShrink: 1 },
  columns: { flexDirection: "row" },
  column: { flex: 1, minWidth: 0 },
  title: { gap: 4, paddingHorizontal: 10, paddingTop: 8, paddingBottom: 10 },
  back: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    paddingTop: 8,
    paddingBottom: 10,
  },
  item: {
    minHeight: MENU_ITEM_HEIGHT - 2,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.md,
    paddingHorizontal: 10,
  },
  itemText: { flex: 1, paddingVertical: 4 },
  divider: {
    height: theme.hairline,
    marginVertical: 4,
    marginHorizontal: 4,
    backgroundColor: theme.colors.separator,
  },
}));
