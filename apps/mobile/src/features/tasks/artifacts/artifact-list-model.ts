import type { FreeTaskArtifact, TaskArtifact } from "@openducktor/contracts";
import { formatElapsedAgo } from "@openducktor/frontend-core/lib/relative-time";
import {
  artifactFormatLabel,
  formatFileSize,
} from "@openducktor/frontend-core/tasks/artifacts/artifact-presentation";
import type { HostDocumentKey } from "@/features/tasks/documents/document-rows";
import type { IconName } from "@/ui/icon";

/** The icon of an artifact, as the desktop collection shows it. */
export const artifactIcon = (mediaType: string): IconName => {
  const type = mediaType.toLowerCase();
  if (type.startsWith("image/")) return "file-image";
  if (type === "text/html" || type === "application/json") return "file-code-2";
  return "file-text";
};

/** The detail line of an artifact, such as "PNG · 12.0 KiB · 3m ago". */
export const artifactDetail = (artifact: TaskArtifact, now: number): string =>
  [
    artifactFormatLabel(artifact.mediaType),
    artifact.classification === "free" ? formatFileSize(artifact.byteSize) : null,
    artifact.updatedAt ? formatElapsedAgo(now - Date.parse(artifact.updatedAt)) : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");

export const workflowDocumentKey = (code: string): HostDocumentKey => code;

/**
 * The free artifact that a link opens: the artifact with the code of the link. A sent citation
 * also gives the ID of the cited artifact. The host can give a deleted code to a new artifact, so
 * a citation link opens no artifact when the artifact with the code has a different ID.
 */
export const linkedArtifact = (
  artifacts: readonly TaskArtifact[],
  link: { code: string; artifactId: string | null },
): FreeTaskArtifact | undefined =>
  artifacts.find(
    (item): item is FreeTaskArtifact =>
      item.classification === "free" &&
      item.code === link.code &&
      (link.artifactId === null || item.artifactId === link.artifactId),
  );
