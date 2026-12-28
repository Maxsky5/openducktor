import { EXTERNAL_FILE_STREAMS_CAPABILITY, FILE_DOWNLOAD_CAPABILITY } from "@openducktor/contracts";
import { useHostCapability } from "../connection/use-host-capability";
import type { ChatLinkedFile } from "../sessions/messages/chat-file-link";

/** Some hosts support downloads only inside the working directory. */
export function useFileDownloadSupport() {
  const downloads = useHostCapability(FILE_DOWNLOAD_CAPABILITY);
  const external = useHostCapability(EXTERNAL_FILE_STREAMS_CAPABILITY);
  return (access: ChatLinkedFile["access"]) => downloads && (access !== "local" || external);
}
