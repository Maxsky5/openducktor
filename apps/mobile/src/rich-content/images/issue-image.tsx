import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";
import { memo, type ReactElement, useMemo } from "react";
import { base64ResourceFileQueryOptions, type ResourceFile } from "@/platform/resource-files";
import { useResourceFiles } from "@/platform/resource-files-context";
import { ImagePlaceholder, LoadedResourceImage } from "./host-image";
import type { TaskImageContext, TaskIssueImageContext } from "./image-source";

/**
 * An image that the source issue of a task attaches, as the desktop `GithubIssueImage`. The host
 * reads it with the repository credentials, and the bytes go to a device cache file. Away from the
 * viewport, the image unmounts, and a placeholder keeps the image height.
 */
export const IssueImage = memo(function IssueImage({
  url,
  task,
  issue,
  alt,
  visible,
  onPress,
  accessibilityHint,
}: {
  url: string;
  task: TaskImageContext;
  issue: TaskIssueImageContext;
  alt: string;
  visible: boolean;
  onPress: (file: ResourceFile) => void;
  accessibilityHint: string;
}): ReactElement {
  return visible ? (
    <LoadedIssueImage
      url={url}
      taskId={task.taskId}
      workspaceId={task.workspaceId}
      issue={issue}
      alt={alt}
      onPress={onPress}
      accessibilityHint={accessibilityHint}
    />
  ) : (
    <ImagePlaceholder alt={alt} loading={false} recyclingKey={url} />
  );
});

function LoadedIssueImage({
  url,
  taskId,
  workspaceId,
  issue,
  ...image
}: {
  url: string;
  taskId: string;
  workspaceId: string;
  issue: TaskIssueImageContext;
  alt: string;
  onPress: (file: ResourceFile) => void;
  accessibilityHint: string;
}): ReactElement {
  const host = useHostClient();
  const files = useResourceFiles();
  const { providerId } = issue;
  const options = useMemo(
    () =>
      base64ResourceFileQueryOptions(
        files,
        ["issue-image", providerId, workspaceId, taskId, url],
        async () => {
          const image = await host.issueImageGet({ workspaceId, taskId, url });
          return { base64: image.bytesBase64, mediaType: image.mediaType };
        },
      ),
    [files, host, providerId, workspaceId, taskId, url],
  );
  return (
    <LoadedResourceImage
      {...image}
      options={options}
      recyclingKey={url}
      failureTitle="The image could not be loaded."
    />
  );
}
