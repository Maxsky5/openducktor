import type { PropsWithChildren, ReactElement, ReactNode } from "react";
import { Platform, ScrollView, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { SafeAreaView } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import { IconButton } from "./icon-button";
import { Text } from "./text";
import { Touchable } from "./touchable";
import { KEYBOARD_DISMISS_ON_DRAG } from "./keyboard-dismiss";
import { ModalLoadingContent } from "./modal-loading-content";
import { ModalWindow } from "./modal-window";

export type InPlaceSheetProps = PropsWithChildren<{
  visible: boolean;
  title: string;
  /** Task identity or a short introduction that stays above the loading body. */
  intro?: ReactNode;
  /** Closes the sheet. A sheet whose action runs passes `dismissible={false}` instead. */
  onClose: () => void;
  /** False while an action runs: the close control and the system back gesture then do nothing. */
  dismissible?: boolean | undefined;
  /** Controls below the scrolling content, such as Cancel and Confirm. */
  footer?: ReactNode;
  /**
   * False when the footer has a Cancel button, so the header shows only the title. Back and the
   * iOS swipe still call `onClose`.
   */
  closeControl?: boolean | undefined;
  /** False when the content is a list that scrolls by itself, such as a `FlashList`. */
  scrolls?: boolean | undefined;
  /** False for content with its own insets, such as grouped list sections. */
  padded?: boolean | undefined;
  /** `surface` for a picker list on the desktop popover color. The default is the grouped color. */
  background?: "grouped" | "surface" | undefined;
  /** Presents the native iOS sheet immediately. Dismissal still uses the native slide. */
  opensImmediately?: boolean | undefined;
  /**
   * Presents the iOS sheet in its own window. The screen below can then navigate during the
   * dismissal, and a sheet of the app root opens above a route sheet, which UIKit refuses otherwise.
   */
  separateIOSWindow?: boolean | undefined;
  /** The sheet finished opening. Android opens the keyboard for a field only after this. */
  onShow?: (() => void) | undefined;
  /** The native window and its closing content have left the screen. */
  onDismiss?: (() => void) | undefined;
  loading?: boolean | undefined;
  loadingLabel?: string | undefined;
}>;

/**
 * A sheet above the current screen for a choice that belongs to it, such as a confirmation or
 * the board filters. The screen stays mounted, so its state and scroll position stay. iOS shows a
 * page sheet that a swipe down closes, with Done in the navigation bar. Android shows a Material
 * full-screen dialog with a close control.
 */
export function InPlaceSheet({
  visible,
  title,
  intro,
  onClose,
  dismissible = true,
  footer,
  closeControl = true,
  scrolls = true,
  padded = true,
  background = "grouped",
  opensImmediately = false,
  separateIOSWindow,
  onShow,
  onDismiss,
  loading = false,
  loadingLabel,
  children,
}: InPlaceSheetProps): ReactElement {
  const ios = Platform.OS === "ios";
  const showCloseControl = closeControl || loading;
  // A closed sheet renders with its screen, so it picks plain style entries instead of a
  // stylesheet variant, which runs native code on each render.
  const backgroundStyle = background === "surface" ? styles.surface : styles.grouped;
  return (
    <ModalWindow
      visible={visible}
      separateIOSWindow={separateIOSWindow}
      animationType={ios && visible && opensImmediately ? "none" : "slide"}
      presentationStyle={ios ? "pageSheet" : "overFullScreen"}
      transparent={!ios}
      onShow={onShow}
      onDismiss={onDismiss}
      onRequestClose={() => {
        if (dismissible) onClose();
      }}
    >
      {/* The theme background sits on a React Native view, so it follows a theme change. */}
      <View style={[styles.root, backgroundStyle]}>
        <SafeAreaView
          style={styles.fill}
          edges={ios ? ["bottom", "left", "right"] : ["top", "bottom", "left", "right"]}
        >
          <InPlaceSheetHeader
            ios={ios}
            title={title}
            onClose={onClose}
            dismissible={dismissible}
            showCloseControl={showCloseControl}
          />
          {intro ? <View style={styles.intro}>{intro}</View> : null}
          {/* Measure the page sheet's screen position. On iOS, padding keeps focused fields
              below the fixed header instead of translating the body behind it. */}
          <View style={styles.keyboardClip}>
            <KeyboardAvoidingView
              behavior={ios ? "padding" : "translate-with-padding"}
              automaticOffset
              style={styles.body}
            >
              <ModalLoadingContent loading={loading} label={loadingLabel}>
                {scrolls ? (
                  <ScrollView
                    style={styles.body}
                    contentContainerStyle={[styles.content, padded && styles.padded]}
                    keyboardShouldPersistTaps="handled"
                    keyboardDismissMode={KEYBOARD_DISMISS_ON_DRAG}
                  >
                    {children}
                  </ScrollView>
                ) : (
                  <View style={styles.body}>{children}</View>
                )}
                {footer ? <View style={[styles.footer, backgroundStyle]}>{footer}</View> : null}
              </ModalLoadingContent>
            </KeyboardAvoidingView>
          </View>
        </SafeAreaView>
      </View>
    </ModalWindow>
  );
}

/** The platform title bar and its guarded close control. */
function InPlaceSheetHeader({
  ios,
  title,
  onClose,
  dismissible,
  showCloseControl,
}: Pick<InPlaceSheetProps, "title" | "onClose"> & {
  ios: boolean;
  dismissible: boolean;
  showCloseControl: boolean;
}): ReactElement {
  return (
    <View style={styles.header}>
      {ios ? <View style={styles.headerSide} /> : null}
      <Text
        variant={ios ? "headline" : "title2"}
        style={[styles.title, ios && styles.centeredTitle]}
        accessibilityRole="header"
        numberOfLines={2}
      >
        {title}
      </Text>
      {ios ? (
        <View style={[styles.headerSide, styles.headerEnd]}>
          {showCloseControl ? (
            <Touchable
              feedback="opacity"
              onPress={onClose}
              disabled={!dismissible}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="Done"
              style={styles.done}
            >
              <Text variant="headline" tone="tint">
                Done
              </Text>
            </Touchable>
          ) : null}
        </View>
      ) : null}
      {!ios && showCloseControl ? (
        <IconButton
          icon="x"
          variant="filled"
          accessibilityLabel="Close"
          onPress={onClose}
          disabled={!dismissible}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  fill: { flex: 1 },
  root: { flex: 1 },
  grouped: { backgroundColor: theme.colors.groupedBackground },
  surface: { backgroundColor: theme.desktop.popover },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.md,
    minHeight: Platform.select({ ios: 56, default: 64 }),
    paddingLeft: Platform.select({ ios: theme.layout.screenPadding, default: theme.space.xl }),
    paddingRight: Platform.select({ ios: theme.layout.screenPadding, default: theme.space.lg }),
  },
  headerSide: { minWidth: theme.touchTarget },
  headerEnd: { alignItems: "flex-end" },
  done: {
    minWidth: theme.touchTarget,
    minHeight: theme.touchTarget,
    alignItems: "flex-end",
    justifyContent: "center",
  },
  title: { flex: 1, paddingVertical: theme.space.xs },
  centeredTitle: { textAlign: "center" },
  body: { flex: 1 },
  intro: {
    paddingHorizontal: theme.layout.screenPadding,
    paddingBottom: theme.space.md,
    gap: theme.space.xs,
  },
  keyboardClip: { flex: 1, overflow: "hidden" },
  content: { paddingBottom: theme.space.xxxl, gap: theme.space.md },
  padded: { paddingHorizontal: theme.layout.screenPadding, paddingTop: theme.space.sm },
  footer: {
    flexDirection: "row",
    gap: theme.space.sm,
    paddingHorizontal: theme.layout.screenPadding,
    paddingTop: theme.space.md,
    paddingBottom: theme.space.md,
    borderTopWidth: theme.hairline,
    borderTopColor: theme.desktop.border,
  },
}));
