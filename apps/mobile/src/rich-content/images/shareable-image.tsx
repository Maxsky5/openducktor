import { memo, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/ui/button";
import { FittedImage } from "./fitted-image";
import { useImageGallery } from "./image-gallery-context";
import { useImageActions } from "./use-image-actions";

export type ShareableImageProps = {
  /** A local file URI, such as a generated image in the device cache. */
  uri: string;
  /** A stable name of the image. Its known aspect ratio keeps the placeholder height. */
  recyclingKey: string;
  alt: string;
  /** The image media type, such as `image/png`. Share targets use it to name the file type. */
  mediaType?: string | undefined;
};

/**
 * An image with Share and Copy actions. A tap opens the full-screen image gallery. Bytes
 * enter JavaScript only for a copy.
 */
export const ShareableImage = memo(function ShareableImage({
  uri,
  recyclingKey,
  alt,
  mediaType,
}: ShareableImageProps): ReactElement {
  const gallery = useImageGallery();
  const { action, share, copy } = useImageActions();
  const busy = action !== null;
  const openPreview = (): void =>
    gallery.openGallery([{ id: recyclingKey, uri, title: alt || "Generated image", mediaType }]);
  return (
    <View style={styles.container}>
      <FittedImage
        uri={uri}
        recyclingKey={recyclingKey}
        alt={alt}
        cachePolicy="memory"
        onPress={openPreview}
        accessibilityHint="Opens the full-screen image gallery."
      />
      <View style={styles.actions}>
        <Button
          label="Share"
          icon="share"
          size="sm"
          variant="gray"
          loading={action === "share"}
          disabled={busy}
          accessibilityLabel="Share image"
          onPress={() => void share(uri, alt, mediaType)}
        />
        <Button
          label="Copy"
          icon="copy"
          size="sm"
          variant="gray"
          loading={action === "copy"}
          disabled={busy}
          accessibilityLabel="Copy image"
          onPress={() => void copy(uri)}
        />
      </View>
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  container: { gap: theme.space.sm },
  actions: { flexDirection: "row", gap: theme.space.sm },
}));
