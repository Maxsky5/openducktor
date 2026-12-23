import {
  buildComputerUsePresentation,
  readToolTiming,
} from "@openducktor/frontend-core/sessions/messages/agent-chat-tool-presentation";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  computerUseToolImages,
  type DeferredToolImage,
} from "@openducktor/frontend-core/sessions/messages/tool-images";
import { getToolLifecyclePhase } from "@openducktor/frontend-core/sessions/messages/tool-lifecycle";
import { useDeferredToolImages } from "@openducktor/frontend-core/sessions/messages/use-deferred-tool-images";
import { memo, type ReactElement, useCallback, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ImageGalleryItem } from "@/rich-content/images/gallery-model";
import { useOptionalImageGallery } from "@/rich-content/images/image-gallery-context";
import { useAppTheme } from "@/theme/app-theme-context";
import { sansWeight } from "@/theme/tokens";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { useToolPartSession, useTranscriptRows } from "../transcript-rows-context";
import { useRowVisible } from "../transcript-visibility";
import { useDisclosure } from "./disclosure";
import { DisclosureMarker, PreText, ToolTiming } from "./row-parts";
import { ToolPartLoader, WithFullToolPart } from "./tool-details";
import { ToolImageStrip } from "./tool-image-strip";
import { toolActivity } from "./tool-status-presentation";

const buildComputerUseGalleryItems = (
  stripImages: ReturnType<typeof computerUseToolImages>,
  deferredById: ReturnType<typeof useDeferredToolImages>,
): ImageGalleryItem[] => {
  const items: ImageGalleryItem[] = [];
  for (const image of stripImages) {
    if (image.kind === "data_uri") {
      items.push({
        id: image.id,
        uri: image.uri,
        title: image.name,
        mediaType: image.mediaType,
        unavailableLabel: image.unavailableLabel,
      });
      continue;
    }
    const resolved = deferredById[image.id];
    if (resolved?.kind === "ready") {
      items.push({
        id: image.id,
        uri: resolved.uri,
        title: image.name,
        mediaType: image.mediaType,
      });
    }
  }
  return items;
};

const useComputerUseGallery = (meta: ToolMeta, rowKey: string) => {
  const gallery = useOptionalImageGallery();
  const { visibleRows } = useTranscriptRows();
  const toolPartSession = useToolPartSession();
  const stripImages = computerUseToolImages(meta);
  const deferredImages = useMemo<readonly DeferredToolImage[]>(
    () =>
      stripImages.filter(
        (image): image is DeferredToolImage => image.kind === "deferred_tool_image",
      ),
    [stripImages],
  );
  const rowVisible = useRowVisible(visibleRows, deferredImages.length > 0 ? rowKey : null);
  const deferredById = useDeferredToolImages(
    deferredImages,
    rowVisible && deferredImages.length > 0,
    toolPartSession,
  );
  const galleryItems = useMemo(
    () => buildComputerUseGalleryItems(stripImages, deferredById),
    [deferredById, stripImages],
  );
  const openScreenshots = useCallback(() => {
    if (!gallery || galleryItems.length === 0) return;
    gallery.openGallery(galleryItems, 0);
  }, [gallery, galleryItems]);
  return { stripImages, galleryReady: galleryItems.length > 0, openScreenshots };
};

/** What a screen reader says of the summary. `open` is null for a call without details. */
const summaryAccessibility = (open: boolean | null, busy: boolean) =>
  open === null
    ? ({ accessibilityRole: "text", accessibilityState: { busy } } as const)
    : ({
        accessibilityRole: "button",
        accessibilityHint: open ? "Hides the details." : "Shows the details.",
        accessibilityState: { expanded: open, busy },
      } as const);

/**
 * The desktop `ComputerUseToolMessage`: a card with the pointer icon, "Computer Use", the
 * action, the screenshot pill, inline screenshot thumbnails, and the timing. A press on the card
 * opens the JavaScript, Error, and Output sections. Tapping the screenshot pill or any inline
 * thumbnail opens the full-screen swipe/pinch-to-zoom image gallery.
 */
export const ComputerUseRow = memo(function ComputerUseRow({
  meta,
  messageTimestamp,
  timeLabel,
  rowKey,
}: {
  meta: ToolMeta;
  messageTimestamp: string;
  timeLabel: string;
  rowKey: string;
}): ReactElement {
  const theme = useAppTheme();
  const { desktop } = theme;
  const presentation = useMemo(() => buildComputerUsePresentation(meta), [meta]);
  const { actionTitle, isFailed, hasDetails, screenshotLabel } = presentation;
  const disclosure = useDisclosure(false, rowKey);
  const timing = readToolTiming(meta, messageTimestamp);
  const { stripImages, galleryReady, openScreenshots } = useComputerUseGallery(meta, rowKey);
  styles.useVariants({ failed: isFailed });
  const summary = (
    <>
      <View style={styles.titleLine}>
        <Icon
          name="mouse-pointer-click"
          size={16}
          colorValue={isFailed ? desktop.destructiveAccent : desktop.mutedForeground}
        />
        <Text style={styles.kind}>Computer Use</Text>
        <ToolTiming
          activity={timing.isActive ? toolActivity(getToolLifecyclePhase(meta)) : null}
          durationMs={timing.durationMs}
          timeLabel={timeLabel}
        />
        {hasDetails ? (
          <DisclosureMarker
            open={disclosure.open}
            animated={disclosure.pressed}
            color={desktop.mutedForeground}
            size={14}
          />
        ) : null}
      </View>
      <Text numberOfLines={1} style={styles.action}>
        {actionTitle}
      </Text>
    </>
  );
  const label = `Computer Use: ${actionTitle}${screenshotLabel ? `, ${screenshotLabel}` : ""}${isFailed ? ", failed" : ""}`;
  return (
    <View style={styles.card}>
      {/* A call can get its details when it ends. The summary keeps its view, so it does not mount
          again. */}
      <Touchable
        feedback="none"
        disabled={!hasDetails}
        dimWhenDisabled={false}
        onPress={disclosure.toggle}
        {...summaryAccessibility(hasDetails ? disclosure.open : null, timing.isActive)}
        accessibilityLabel={label}
        style={styles.summary}
      >
        {summary}
      </Touchable>
      {screenshotLabel ? (
        <Touchable
          feedback="scale"
          radius={theme.radius.pill}
          disabled={!galleryReady}
          onPress={openScreenshots}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={screenshotLabel}
          accessibilityHint="Opens the full-screen image gallery."
          style={[styles.pill, !galleryReady ? styles.pillDisabled : null]}
        >
          <Icon name="image" size={12} colorValue={desktop.foreground} />
          <Text style={styles.pillText}>{screenshotLabel}</Text>
        </Touchable>
      ) : null}
      {stripImages.length > 0 ? <ToolImageStrip images={stripImages} rowKey={rowKey} /> : null}
      {hasDetails && disclosure.open ? (
        <View style={styles.details}>
          <WithFullToolPart meta={meta}>
            {(shown) => <ComputerUseSections meta={shown} />}
          </WithFullToolPart>
        </View>
      ) : null}
    </View>
  );
});

/**
 * The JavaScript, Error, and Output sections of a call that has them. When compact history cut
 * the output, the Output section reads the full call.
 */
function ComputerUseSections({ meta }: { meta: ToolMeta }): ReactElement {
  const { desktop } = useAppTheme();
  const { code, errorText, outputText } = useMemo(() => buildComputerUsePresentation(meta), [meta]);
  const inputCut = meta.detailsOmitted?.input === true;
  const outputCut = meta.detailsOmitted?.output === true;
  return (
    <>
      {code.length > 0 || inputCut ? (
        inputCut ? (
          <Section label="JavaScript">
            <ToolPartLoader meta={meta} what="input" color={desktop.foreground} />
          </Section>
        ) : (
          <Section label="JavaScript" text={code} />
        )
      ) : null}
      {errorText.length > 0 ? (
        outputCut ? (
          <Section label="Error" error>
            <ToolPartLoader
              meta={meta}
              what="output"
              color={desktop.destructiveSurfaceForeground}
            />
          </Section>
        ) : (
          <Section label="Error" text={errorText} error />
        )
      ) : null}
      {outputText.length > 0 ? (
        outputCut ? (
          <Section label="Output">
            <ToolPartLoader meta={meta} what="output" color={desktop.foreground} />
          </Section>
        ) : (
          <Section label="Output" text={outputText} />
        )
      ) : null}
    </>
  );
}

/** The desktop `ComputerUseSection`: a `rounded border` box with a label and pre text. */
function Section({
  label,
  text,
  error = false,
  children,
}: {
  label: string;
  text?: string;
  error?: boolean;
  /** The body instead of `text`. */
  children?: ReactElement;
}): ReactElement {
  const theme = useAppTheme();
  const color = error ? theme.desktop.destructiveSurfaceForeground : theme.desktop.foreground;
  styles.useVariants({ section: error ? "error" : "plain" });
  return (
    <View style={styles.section}>
      <Text style={[styles.sectionLabel, { color }]}>{label}</Text>
      <View style={styles.sectionBody}>
        {children ?? <PreText text={text ?? ""} color={color} />}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The desktop card: `my-2 rounded-lg border px-3 py-2 shadow-sm`, destructive when it failed.
  card: {
    marginVertical: theme.space.sm,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm,
    gap: theme.space.sm,
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    borderWidth: 1,
    boxShadow: theme.shadows.card,
    variants: {
      failed: {
        true: {
          borderColor: theme.desktop.destructiveBorder,
          backgroundColor: theme.desktop.destructiveSurface,
        },
        false: { borderColor: theme.desktop.border, backgroundColor: theme.desktop.raised },
      },
    },
  },
  summary: { gap: 2 },
  titleLine: { flexDirection: "row", alignItems: "center", gap: theme.space.sm, minHeight: 22 },
  kind: {
    ...sansWeight("semibold"),
    fontSize: 11.5,
    lineHeight: 16,
    letterSpacing: 0.5,
    textTransform: "uppercase",
    color: theme.desktop.mutedForeground,
  },
  action: {
    ...sansWeight("medium"),
    fontSize: 15,
    lineHeight: 20,
    variants: {
      failed: {
        true: { color: theme.desktop.destructiveSurfaceForeground },
        false: { color: theme.desktop.foreground },
      },
    },
  },
  // The desktop pill: `rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[11px]`.
  pill: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: theme.space.xs,
    paddingHorizontal: theme.space.sm,
    paddingVertical: 2,
    borderRadius: theme.radius.pill,
    borderWidth: 1,
    borderColor: theme.desktop.border,
    backgroundColor: theme.colors.chipFill,
  },
  pillDisabled: { opacity: 0.6 },
  pillText: {
    ...sansWeight("medium"),
    fontSize: 11.5,
    lineHeight: 16,
    color: theme.desktop.foreground,
  },
  details: { gap: theme.space.sm },
  section: {
    borderWidth: 1,
    borderRadius: 4,
    variants: {
      section: {
        plain: {
          borderColor: theme.desktop.border,
          backgroundColor: theme.colors.nestedFill,
        },
        error: {
          borderColor: theme.desktop.destructiveBorder,
          backgroundColor: theme.desktop.destructiveSurface,
        },
      },
    },
  },
  sectionLabel: {
    ...sansWeight("medium"),
    fontSize: 13,
    lineHeight: 18,
    paddingHorizontal: theme.space.sm,
    paddingVertical: theme.space.xs,
  },
  sectionBody: { paddingHorizontal: theme.space.sm, paddingBottom: theme.space.sm },
}));
