import { useClientConnection } from "@openducktor/frontend-core/connection/client-connection-react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import type { UserAttachmentPart } from "@openducktor/frontend-core/sessions/messages/agent-chat-user-message-content";
import { useQuery } from "@tanstack/react-query";
import { Image } from "expo-image";
import { memo, type ReactElement, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  ATTACHMENT_KIND_ICONS,
  ATTACHMENT_KIND_LABELS,
} from "@/features/composer/composer-attachments";
import { useActiveSession } from "@/host-session/active-session-context";
import type { DeviceFileReference } from "@openducktor/frontend-core/platform/device-file";
import { pickedFileUri } from "@/platform/device-files";
import { dataUriFileQueryOptions, resourceFileQueryOptions } from "@/platform/resource-files";
import { useResourceFiles } from "@/platform/resource-files-context";
import { useImageActions } from "@/rich-content/images/use-image-actions";
import { useAppTheme } from "@/theme/app-theme-context";
import { sansWeight } from "@/theme/tokens";
import { LoaderSpinner } from "@/ui/loader-spinner";
import { Icon } from "@/ui/icon";
import { Text } from "@/ui/text";
import { Touchable } from "@/ui/touchable";
import { useTranscriptRows } from "../transcript-rows-context";
import { useRowVisible } from "../transcript-visibility";

/** The picked image of a message that the host did not report yet, or null. */
const pickedImageUri = (attachment: UserAttachmentPart["attachment"]): string | null => {
  if (attachment.kind !== "image" || !("file" in attachment) || !attachment.file) return null;
  // SAFETY: Only the composer of this app adds `file`, from a picker of this device.
  return pickedFileUri(attachment.file as DeviceFileReference);
};

/**
 * The desktop transcript attachment chip: a card 128 wide with an image thumbnail from the host
 * while the row is in view, and the file icon and name under it. A tap on the thumbnail opens the
 * image. Other files show only the icon and name.
 */
export const AttachmentPreview = memo(function AttachmentPreview({
  part,
  rowKey,
}: {
  part: UserAttachmentPart;
  rowKey: string;
}): ReactElement {
  const theme = useAppTheme();
  const { attachment } = part;
  const localUri = pickedImageUri(attachment);
  const previewable =
    attachment.kind === "image" &&
    attachment.localPreviewAvailable !== false &&
    (localUri !== null || attachment.path.trim().length > 0);
  const label = `${ATTACHMENT_KIND_LABELS[attachment.kind]} attachment ${attachment.name}`;
  return (
    <View
      style={styles.chip}
      // A preview is its own control, so screen readers reach it inside the chip.
      accessible={!previewable}
      accessibilityRole="text"
      accessibilityLabel={label}
    >
      {previewable ? (
        <View style={styles.thumbnail}>
          {localUri !== null ? (
            <ShareableImage
              uri={localUri}
              name={attachment.name}
              label={label}
              mediaType={attachment.mime}
            />
          ) : (
            <SentImage
              id={attachment.id}
              path={attachment.path}
              stagedPath={attachment.stagedPath}
              name={attachment.name}
              label={label}
              mediaType={attachment.mime}
              rowKey={rowKey}
            />
          )}
        </View>
      ) : null}
      <View style={styles.name}>
        <Icon
          name={ATTACHMENT_KIND_ICONS[attachment.kind]}
          size={16}
          colorValue={theme.desktop.mutedForeground}
        />
        <Text numberOfLines={1} ellipsizeMode="middle" style={styles.nameText}>
          {attachment.name}
        </Text>
      </View>
    </View>
  );
});

/** An image that the host reports. The one that this device sent shows from the device. */
function SentImage(props: StagedImageProps & { rowKey: string }): ReactElement {
  const { stagedFiles } = useClientConnection();
  const {
    sessionRef: { runnerId },
  } = useTranscriptRows();
  const { name, label, mediaType } = props;
  const file = stagedFiles.localFile(runnerId, props);
  const uri = file && pickedFileUri(file);
  return uri ? (
    <ShareableImage uri={uri} name={name} label={label} mediaType={mediaType} />
  ) : (
    <StagedImage {...props} />
  );
}

type StagedImageProps = {
  /** The ID of the attachment. */
  id: string;
  /** The path on the runner, or the content of the image as a data URL. */
  path: string;
  stagedPath?: string | undefined;
  name: string;
  /** The spoken name of the attachment. */
  label: string;
  mediaType: string | undefined;
};

function StagedImage({
  rowKey,
  ...image
}: StagedImageProps & { rowKey: string }): ReactElement | null {
  const { visibleRows } = useTranscriptRows();
  const visible = useRowVisible(visibleRows, rowKey);
  // A few rows away from the viewport, the read unmounts, so its device file goes away. The frame
  // keeps its size.
  return visible ? <StagedImageRead {...image} /> : null;
}

/** The image preview from the host. */
function StagedImageRead({ id, path, name, label, mediaType }: StagedImageProps): ReactElement {
  const theme = useAppTheme();
  const { resources } = useActiveSession();
  const files = useResourceFiles();
  const {
    sessionRef: { runnerId },
  } = useTranscriptRows();
  const options = useMemo(
    () =>
      path.startsWith("data:")
        ? dataUriFileQueryOptions(files, id, path)
        : resourceFileQueryOptions(files, ["staged-preview", runnerId, path], (signal) =>
            resources.readStagedPreview({ runnerId, path }, signal),
          ),
    [files, id, path, resources, runnerId],
  );
  const query = useQuery(options);
  const uri = query.data?.uri;
  if (query.isError) {
    return (
      <View style={styles.unavailable}>
        <Text numberOfLines={4} selectable style={styles.unavailableText}>
          {`Preview unavailable. ${errorMessage(query.error)}`}
        </Text>
      </View>
    );
  }
  if (uri === undefined) {
    return (
      <View style={styles.loading}>
        <LoaderSpinner size={16} color={theme.desktop.mutedForeground} />
      </View>
    );
  }
  return (
    <ShareableImage
      uri={uri}
      name={name}
      label={label}
      mediaType={mediaType}
      recyclingKey={uri}
      transition={120}
    />
  );
}

/**
 * An image preview. A tap opens the share sheet, which previews the full image and saves it, as a
 * tap on a generated image does.
 */
function ShareableImage({
  uri,
  name,
  label,
  mediaType,
  ...image
}: Omit<StagedImageProps, "id" | "path" | "stagedPath"> & {
  uri: string;
  recyclingKey?: string;
  transition?: number;
}): ReactElement {
  const { action, share } = useImageActions();
  return (
    <Touchable
      feedback="opacity"
      disabled={action !== null}
      onPress={() => void share(uri, name, mediaType)}
      accessibilityRole="imagebutton"
      accessibilityLabel={label}
      accessibilityHint="Opens the share sheet to preview or save the image."
      containerStyle={styles.image}
      style={styles.image}
    >
      <Image {...image} source={uri} contentFit="cover" cachePolicy="memory" style={styles.image} />
    </Touchable>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The desktop chip: `w-32 rounded-lg border border-border bg-card`.
  chip: {
    width: 128,
    borderRadius: theme.radius.lg,
    borderCurve: "continuous",
    borderWidth: 1,
    borderColor: theme.desktop.border,
    backgroundColor: theme.desktop.raised,
    overflow: "hidden",
  },
  // The desktop thumbnail: `h-24 bg-muted`.
  thumbnail: { height: 96, backgroundColor: theme.desktop.muted },
  image: { width: "100%", height: "100%" },
  loading: { flex: 1, alignItems: "center", justifyContent: "center" },
  unavailable: { flex: 1, alignItems: "center", justifyContent: "center", padding: theme.space.sm },
  unavailableText: {
    ...sansWeight("regular"),
    fontSize: 11,
    lineHeight: 14,
    textAlign: "center",
    color: theme.desktop.mutedForeground,
  },
  // The desktop name row: `flex items-center gap-2 px-3 py-2`.
  name: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.sm,
    paddingHorizontal: theme.space.md,
    paddingVertical: theme.space.sm,
  },
  nameText: {
    ...sansWeight("regular"),
    flex: 1,
    fontSize: 12.5,
    lineHeight: 17,
    color: theme.desktop.foreground,
  },
}));
