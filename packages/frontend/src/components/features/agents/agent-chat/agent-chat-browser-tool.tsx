import type { RunnerId } from "@openducktor/contracts";
import { formatRawJsonLikeText } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model";
import type { ToolMeta } from "@openducktor/frontend-core/sessions/messages/agent-chat-message-card-model.types";
import { browserToolScreenshotPaths } from "@openducktor/frontend-core/sessions/messages/local-image-path";
import {
  toolCallImageRevision,
  type LocalFileToolImage,
} from "@openducktor/frontend-core/sessions/messages/tool-images";
import {
  hasNonEmptyInput,
  hasNonEmptyText,
} from "@openducktor/frontend-core/sessions/messages/tool-lifecycle";
import { Globe } from "lucide-react";
import { type ReactElement, useMemo } from "react";
import { ActionToolCard, type ActionToolSection } from "./agent-chat-action-tool-card";
import { browserToolTitle } from "./browser-tool-summary";

type BrowserToolMessageProps = {
  /** The runner of the session, which keeps the screenshot files. */
  runnerId: RunnerId | null;
  meta: ToolMeta;
  /** The browser action, such as `click`. */
  action: string;
  messageTimestamp: string;
  timeLabel: string;
};

const MISSING_RUNNER_ERROR =
  "The session of this call is unavailable, so its screenshots cannot load.";

/**
 * One `odt_browser_*` call: its action, inline thumbnails of the screenshots it saved, and its
 * input and result. A failed call shows its error message under the row.
 */
export const BrowserToolMessage = ({
  runnerId,
  meta,
  action,
  messageTimestamp,
  timeLabel,
}: BrowserToolMessageProps): ReactElement => {
  const revision = toolCallImageRevision(meta);
  const images = useMemo<readonly LocalFileToolImage[]>(
    () =>
      browserToolScreenshotPaths(meta.output).map((path, index) => ({
        kind: "local_file",
        id: `${meta.callId}:browser-screenshot:${index}`,
        path,
        name: `Browser screenshot ${index + 1}`,
        revision,
        pending: false,
      })),
    [meta.callId, meta.output, revision],
  );

  return (
    <ActionToolCard
      meta={meta}
      messageTimestamp={messageTimestamp}
      timeLabel={timeLabel}
      icon={Globe}
      label="Browser"
      title={browserToolTitle(action, meta.input)}
      screenshots={{
        images,
        runnerId,
        stripLabel: "Browser screenshots",
        dialogTitle: images.length > 1 ? "Browser screenshots" : "Browser screenshot",
        missingRunnerError: MISSING_RUNNER_ERROR,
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
