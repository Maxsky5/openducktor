import { type ChatFileScope, MEDIA_PREVIEW_PATH, type RunnerId } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import type { ClientFeedback } from "@openducktor/frontend-core/platform/client-feedback";
import {
  type ChatLinkedFile,
  chatLinkedFilePaths,
} from "@openducktor/frontend-core/sessions/messages/chat-file-link";
import type { ActionMenuItem } from "@/ui/action-menu";
import type { HostClient } from "@openducktor/host-client";
import type { RemoteTransport } from "@openducktor/host-client/remote";
import type { PartFile } from "@/platform/resource-files";
import { encodeBase64 } from "@/rich-content/isolated-page/terminal-bytes";
import { formatFileSize } from "./file-tree-model";

/** One host file that the file menu acts on, with the runner and the read scope of its view. */
export type FileActionTarget = {
  runnerId: RunnerId;
  file: ChatLinkedFile;
  /** The chat that owns the file. A task worktree file has no scope. */
  scope?: ChatFileScope | undefined;
};

export type FileMenuAction = "share" | "copy-name" | "copy-relative" | "copy-full";

export const FILE_DOWNLOAD_UPDATE_REASON = "Update OpenDucktor on the host to download files.";
export const LOCAL_FILE_DOWNLOAD_REASON =
  "Files outside the working directory cannot be downloaded remotely.";
export const OUTSIDE_WORKING_DIRECTORY = "The file is outside the working directory.";

/** Why Share file is off for this file, or null when it can run. */
const shareDisabledReason = (file: ChatLinkedFile, canDownload: boolean): string | null => {
  if (!canDownload) return FILE_DOWNLOAD_UPDATE_REASON;
  if (file.access === "local") return LOCAL_FILE_DOWNLOAD_REASON;
  return null;
};

/**
 * The file menu of the phone. The host is remote, so the menu has no open, reveal, or default app
 * actions. A disabled Share file shows its reason under its title.
 */
export const fileMenuItems = (
  file: ChatLinkedFile,
  canDownload: boolean,
): ActionMenuItem<FileMenuAction>[] => {
  const reason = shareDisabledReason(file, canDownload);
  return [
    {
      id: "share",
      title: "Share file",
      icon: "share",
      command: true,
      disabled: reason !== null,
      detail: reason ?? undefined,
    },
    { id: "copy-name", title: "Copy file name", icon: "copy" },
    // A file outside the working directory has no relative path, as on the desktop.
    ...(file.access === "local"
      ? []
      : [{ id: "copy-relative" as const, title: "Copy relative path", icon: "copy" as const }]),
    { id: "copy-full", title: "Copy full path", icon: "copy" },
  ];
};

/** The URL of the media stream route of the host, as the desktop remote shell builds it. */
export const mediaStreamUrl = (endpoint: string, streamId: string): string =>
  new URL(endpoint).href.replace(/\/$/, "") + MEDIA_PREVIEW_PATH + streamId;

/**
 * Writes the answer of a stream URL into a device file, through the HTTP transport of the app. The
 * transport never follows a redirect and sends no `Origin`, so the host treats it as a native
 * client. A status outside 2xx writes no file.
 */
export const downloadToPartFile =
  (request: RemoteTransport["request"], createPartFile: (fileName: string) => PartFile) =>
  async (url: string, fileName: string): Promise<{ uri: string; status: number }> => {
    const response = await request("GET", url, {}, new AbortController().signal);
    const chunks = response.body[Symbol.asyncIterator]();
    if (response.status < 200 || response.status > 299) {
      await chunks.return?.();
      return { uri: "", status: response.status };
    }
    const file = createPartFile(fileName);
    for (let next = await chunks.next(); !next.done; next = await chunks.next()) {
      // Each chunk appends after the one before, so the writes stay in order.
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      await file.appendBase64(encodeBase64(next.value));
    }
    return { uri: file.uri, status: response.status };
  };

/** The reason that the user sees for a download answer outside 2xx. */
const downloadStatusReason = (status: number): string => {
  if (status === 404) return "The download link expired. Try again.";
  if (status === 410) return "The file changed or no longer exists. Try again.";
  return `The host answered the download with HTTP ${status}. Try again.`;
};

export type ShareHostFileDependencies = {
  host: Pick<HostClient, "filesystemPrepareFileDownload">;
  /** The address of the connected host. */
  endpoint: string;
  /** Writes the answer of `url` into a device file named `fileName`, with its HTTP status. */
  download: (url: string, fileName: string) => Promise<{ uri: string; status: number }>;
  /** Opens the share sheet. False when the device cannot share files. */
  share: (uri: string, title: string) => Promise<boolean>;
  feedback: ClientFeedback;
};

/**
 * Copies a host file to the device and opens the share sheet, from which the user saves or sends
 * it. One notice shows until the download ends. A failure shows its reason, and the user can pick
 * Share file again. A closed share sheet does nothing more.
 */
export const shareHostFile = async (
  target: FileActionTarget,
  { host, endpoint, download, share, feedback }: ShareHostFileDependencies,
): Promise<void> => {
  const { fileName, fullPath } = chatLinkedFilePaths(target.file);
  const id = `file-share:${target.runnerId}:${fullPath}`;
  feedback.show("info", `Downloading ${fileName}`, { id, duration: Infinity });
  try {
    const prepared = await host.filesystemPrepareFileDownload({
      runnerId: target.runnerId,
      rootPath: target.file.rootPath,
      relativePath: target.file.relativePath,
      scope: target.scope,
    });
    if (!prepared.streamId) throw new Error("The host did not give a download link. Try again.");
    feedback.show("info", `Downloading ${fileName}`, {
      id,
      duration: Infinity,
      description: formatFileSize(prepared.size),
    });
    const saved = await download(mediaStreamUrl(endpoint, prepared.streamId), fileName);
    if (saved.status < 200 || saved.status > 299) {
      throw new Error(downloadStatusReason(saved.status));
    }
    feedback.dismiss(id);
    if (!(await share(saved.uri, fileName))) {
      feedback.show("warning", "Sharing is not available on this device.");
    }
  } catch (cause) {
    feedback.show("error", `${fileName} was not shared.`, { id, description: errorMessage(cause) });
  }
};
