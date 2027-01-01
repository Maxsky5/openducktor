import {
  BROWSER_FILE_LIMIT,
  LOCAL_ATTACHMENT_BYTE_LIMIT,
  type BrowserUpload,
  type BrowserPromptAnswer,
  type BrowserTabSummary,
} from "@openducktor/contracts";
import { HostBrowserClientError, type HostClient } from "@openducktor/host-client";
import type { AttachmentStager, DeviceFileReference } from "../platform/device-file";

/** Another view can answer the same prompt first. */
export const answerBrowserPrompt = (
  client: Pick<HostClient, "browserPromptAnswer">,
  tab: Pick<BrowserTabSummary, "runnerId" | "tabId">,
  promptId: string,
  answer: BrowserPromptAnswer,
): Promise<void> =>
  client
    .browserPromptAnswer({ runnerId: tab.runnerId, tabId: tab.tabId, promptId, answer })
    .catch((cause: unknown) => {
      if (!(cause instanceof HostBrowserClientError && cause.code === "browser_prompt_not_found"))
        throw cause;
    });

export async function uploadBrowserFiles(
  ref: BrowserUpload & { runnerId: string },
  multiple: boolean,
  files: readonly DeviceFileReference[],
  stage: AttachmentStager,
  answer: (value: BrowserPromptAnswer) => Promise<void>,
) {
  if (!files.length) return;
  if (!multiple && files.length > 1) throw new Error("Choose one file.");
  if (files.length > BROWSER_FILE_LIMIT)
    throw new Error(`Choose at most ${BROWSER_FILE_LIMIT} files.`);
  if (files.some((file) => file.size < 1 || file.size > LOCAL_ATTACHMENT_BYTE_LIMIT))
    throw new Error("Choose files of 1 byte to 32 MiB each.");
  const { tabId, promptId, runnerId } = ref;
  const paths: string[] = [];
  try {
    for (const file of files) paths.push(await stage(file, runnerId, { tabId, promptId }));
  } catch (error) {
    // Cancel the chooser so the runner can discard the files that arrived.
    await answer({ kind: "file_chooser", paths: [] });
    throw error;
  }
  await answer({ kind: "file_chooser", paths });
}
