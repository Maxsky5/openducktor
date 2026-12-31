import type { PropsWithChildren, ReactElement, ReactNode } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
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
   * iOS swipe still call `onClose`. Use `icon` for a close button next to a separate action.
   */
  closeControl?: boolean | "icon" | undefined;
  /** Fit a short review to its contents instead of filling the Android window. */
  androidBottomSheet?: boolean;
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
  /** The native window and its closing content have left the screen. */
  onDismiss?: (() => void) | undefined;
  loading?: boolean | undefined;
  loadingLabel?: string | undefined;
}>;

/**
 * A sheet above the current screen for a choice that belongs to it, such as a confirmation or
 * the board filters. The screen stays mounted, so its state and scroll position stay. iOS shows a
 * page sheet that a swipe down closes, with Done in the navigation bar. Android shows a Material
 * full-screen dialog by default. A short review can use a bottom sheet.
 */
export function InPlaceSheet({
  visible,
  title,
  intro,
  onClose,
  dismissible = true,
  footer,
  closeControl = true,
  androidBottomSheet = false,
  scrolls = true,
  padded = true,
  background = "grouped",
  opensImmediately = false,
  separateIOSWindow,
  onDismiss,
  loading = false,
  loadingLabel,
  children,
}: InPlaceSheetProps): ReactElement {
  const ios = Platform.OS === "ios";
  const showCloseControl = closeControl || loading;
  const bottom = !ios && androidBottomSheet;
  const bodyStyle = bottom ? styles.fit : styles.body;
  return (
    <ModalWindow
      visible={visible}
      separateIOSWindow={separateIOSWindow}
      animationType={ios && visible && opensImmediately ? "none" : "slide"}
      presentationStyle={ios ? "pageSheet" : "overFullScreen"}
      transparent={!ios}
      onDismiss={onDismiss}
      onRequestClose={() => {
        if (dismissible) onClose();
      }}
    >
      <SheetSurface
        bottom={bottom}
        background={background}
        dismissible={dismissible}
        onClose={onClose}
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
        <View style={[styles.keyboardClip, bodyStyle]}>
          <KeyboardAvoidingView
            behavior={ios ? "padding" : "translate-with-padding"}
            automaticOffset
            style={bodyStyle}
          >
            <ModalLoadingContent style={bodyStyle} loading={loading} label={loadingLabel}>
              {scrolls ? (
                <ScrollView
                  style={bodyStyle}
                  contentContainerStyle={[
                    styles.content,
                    padded && styles.padded,
                    bottom && styles.shortContent,
                  ]}
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode={KEYBOARD_DISMISS_ON_DRAG}
                >
                  {children}
                </ScrollView>
              ) : (
                <View style={bodyStyle}>{children}</View>
              )}
              {footer ? <View style={styles.footer}>{footer}</View> : null}
            </ModalLoadingContent>
          </KeyboardAvoidingView>
        </View>
      </SheetSurface>
    </ModalWindow>
  );
}

function SheetSurface({
  bottom,
  background,
  dismissible,
  onClose,
  children,
}: PropsWithChildren<
  Pick<InPlaceSheetProps, "background" | "dismissible" | "onClose"> & { bottom: boolean }
>) {
  const backgroundStyle = background === "surface" ? styles.surface : styles.grouped;
  const content = (
    <SafeAreaView
      style={bottom ? styles.fit : styles.fill}
      edges={
        Platform.OS === "ios" || bottom
          ? ["bottom", "left", "right"]
          : ["top", "bottom", "left", "right"]
      }
    >
      {children}
    </SafeAreaView>
  );
  // The background stays on a React Native view. SafeAreaView would keep the color of the old theme.
  if (!bottom) return <View style={[styles.root, backgroundStyle]}>{content}</View>;
  return (
    <View style={styles.backdrop}>
      <Pressable
        style={styles.scrim}
        onPress={onClose}
        disabled={dismissible === false}
        accessible={false}
      />
      <View style={[styles.bottom, backgroundStyle]}>{content}</View>
    </View>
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
  showCloseControl: boolean | "icon";
}): ReactElement {
  const showDone = ios && showCloseControl !== "icon";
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
      {showDone ? (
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
      {!showDone && showCloseControl ? (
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
  keyboardClip: { overflow: "hidden" },
  backdrop: { flex: 1, justifyContent: "flex-end", paddingTop: theme.space.xxl },
  scrim: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: theme.colors.scrim,
  },
  bottom: {
    flexShrink: 1,
    width: "100%",
    maxWidth: 580,
    alignSelf: "center",
    borderTopLeftRadius: theme.radius.xxl,
    borderTopRightRadius: theme.radius.xxl,
    overflow: "hidden",
  },
  fit: { flex: 0, flexShrink: 1, flexBasis: "auto" },
  shortContent: { paddingBottom: theme.space.lg },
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
