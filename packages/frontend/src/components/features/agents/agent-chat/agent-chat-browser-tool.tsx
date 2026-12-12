import type { RunnerId } from "@openducktor/contracts";
import { useQueries } from "@tanstack/react-query";
import { Globe } from "lucide-react";
import { type ReactElement, useState } from "react";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { formatRawJsonLikeText } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import {
  hasNonEmptyInput,
  hasNonEmptyText,
} from "@openducktor/frontend-core/sessions/messages/tool-lifecycle";
import { localImageDataUrl, localImageQueryOptions } from "@/state/queries/local-images";
import { ActionToolCard, type ActionToolSection } from "./agent-chat-action-tool-card";
import { browserToolScreenshotPaths, browserToolTitle } from "./browser-tool-summary";

type BrowserToolMessageProps = {
  /** The runner of the session, which keeps the screenshot files. */
  runnerId: RunnerId | null;
  meta: ToolMeta;
  /** The browser action, such as `click`. */
  action: string;
  messageTimestamp: string;
  timeLabel: string;
};

/**
 * One `odt_browser_*` call: its action, the screenshot it saved, and its input and result. The
 * screenshot loads from the host when the user opens it. A failed call shows its error message
 * under the row.
 */
export const BrowserToolMessage = ({
  runnerId,
  meta,
  action,
  messageTimestamp,
  timeLabel,
}: BrowserToolMessageProps): ReactElement => {
  const paths = browserToolScreenshotPaths(meta.output);
  const [requested, setRequested] = useState(false);
  const images = useQueries({
    queries: runnerId
      ? paths.map((path) => ({ ...localImageQueryOptions(runnerId, path), enabled: requested }))
      : [],
  });
  const sources = images.flatMap((image) =>
    image.isSuccess ? [localImageDataUrl(image.data)] : [],
  );
  const failure = images.find((image) => image.isError)?.error;
  return (
    <ActionToolCard
      meta={meta}
      messageTimestamp={messageTimestamp}
      timeLabel={timeLabel}
      icon={Globe}
      label="Browser"
      title={browserToolTitle(action, meta.input)}
      screenshots={{
        count: paths.length,
        sources: sources.length === paths.length && paths.length > 0 ? sources : null,
        load: () => setRequested(true),
        error: failure
          ? errorMessage(failure)
          : requested && !runnerId
            ? "The session of this call is unavailable, so its screenshots cannot load."
            : null,
      }}
      sections={browserToolSections}
    />
  );
};

const browserToolSections = (meta: ToolMeta): ActionToolSection[] => [
  {
    label: "Input",
    text: hasNonEmptyInput(meta.input) ? JSON.stringify(meta.input, null, 2) : "",
  },
  {
    label: "Error",
    text: hasNonEmptyText(meta.error) ? formatRawJsonLikeText(meta.error) : "",
    tone: "error",
  },
  {
    label: "Output",
    text: hasNonEmptyText(meta.output) ? formatRawJsonLikeText(meta.output) : "",
  },
];
