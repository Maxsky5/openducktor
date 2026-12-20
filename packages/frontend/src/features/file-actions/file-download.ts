import type { WorkspaceFileDownloadInput } from "@openducktor/contracts";
import type { HostClient } from "@openducktor/host-client";
import {
  downloadStatusReason,
  MISSING_DOWNLOAD_LINK,
} from "@openducktor/frontend-core/files/file-actions";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { chatLinkedFilePaths } from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import { formatFileSize } from "@openducktor/frontend-core/tasks/artifacts/artifact-presentation";
import { toast } from "sonner";
import { saveBlob } from "@/lib/save-blob";
import type { ShellPlatform } from "@/lib/shell-bridge";
import type { FileActionTarget } from "./file-action-target";

const PROGRESS_INTERVAL_MS = 250;
const BLOB_PART_BYTES = 8 * 1024 * 1024;

type DownloadDependencies = {
  host: Pick<HostClient, "filesystemPrepareFileDownload">;
  resolveMediaSource: ShellPlatform["resolveMediaSource"];
};

/**
 * Reads the response body, and reports the received bytes at most a few times per second. Each
 * few MiB move into Blob storage, which Chromium can keep on disk, so a large file never stays in
 * JavaScript memory.
 */
const readBody = async (
  response: Response,
  onProgress: (received: number, total: number | null) => void,
): Promise<Blob> => {
  const length = Number(response.headers.get("content-length"));
  const total = Number.isFinite(length) && length > 0 ? length : null;
  if (!response.body) return response.blob();
  const reader = response.body.getReader();
  const parts: Blob[] = [];
  let pending: Uint8Array<ArrayBuffer>[] = [];
  let pendingBytes = 0;
  let received = 0;
  let reportedAt = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    pending.push(value);
    pendingBytes += value.byteLength;
    received += value.byteLength;
    if (pendingBytes >= BLOB_PART_BYTES) {
      parts.push(new Blob(pending));
      pending = [];
      pendingBytes = 0;
    }
    const now = performance.now();
    if (now - reportedAt >= PROGRESS_INTERVAL_MS) {
      reportedAt = now;
      onProgress(received, total);
    }
  }
  parts.push(new Blob(pending));
  return new Blob(parts);
};

/**
 * Downloads the saved file through the media stream route of the host. One notification shows
 * until the file goes to the browser download or the Save dialog. A failure offers Retry.
 */
export const downloadFile = async (
  target: FileActionTarget,
  dependencies: DownloadDependencies,
): Promise<void> => {
  const { fileName } = chatLinkedFilePaths(target.file);
  const toastId = toast.loading(`Downloading ${fileName}`);
  try {
    const input: WorkspaceFileDownloadInput = {
      runnerId: target.runnerId,
      rootPath: target.file.rootPath,
      relativePath: target.file.relativePath,
    };
    if (target.scope) input.scope = target.scope;
    const prepared = await dependencies.host.filesystemPrepareFileDownload(input);
    if (!prepared.streamId) throw new Error(MISSING_DOWNLOAD_LINK);
    const source = await dependencies.resolveMediaSource(prepared.streamId);
    const response = await fetch(source.src, {
      mode: "cors",
      credentials: source.crossOrigin === "use-credentials" ? "include" : "omit",
      cache: "no-store",
      // The protocol forbids redirects of work requests.
      redirect: "error",
    });
    if (!response.ok) throw new Error(downloadStatusReason(response.status));
    const blob = await readBody(response, (received, total) =>
      toast.loading(`Downloading ${fileName}`, {
        id: toastId,
        description:
          total === null
            ? formatFileSize(received)
            : `${formatFileSize(received)} of ${formatFileSize(total)}`,
      }),
    );
    saveBlob(blob, fileName);
    toast.dismiss(toastId);
  } catch (cause) {
    toast.error(`Failed to download ${fileName}`, {
      id: toastId,
      description: errorMessage(cause),
      action: { label: "Retry", onClick: () => void downloadFile(target, dependencies) },
    });
  }
};
