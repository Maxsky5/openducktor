import type { TaskAssetRenderContext } from "@openducktor/contracts";
import type { ReactElement } from "react";
import {
  type IssueImageContext,
  IssueMarkdownRenderer,
} from "@/components/features/issue-source/issue-markdown-renderer";
import type { MarkdownImageSource } from "@/components/ui/markdown-host-image-kind";

type TaskDescriptionMarkdownPreviewProps = {
  markdown: string;
  renderContext: Omit<TaskAssetRenderContext, "assetId"> | null;
  imageSource: MarkdownImageSource | undefined;
  issueImageContext: IssueImageContext | undefined;
  /** The local preview URLs of images that the draft added and did not save, by asset id. */
  previews: ReadonlyMap<string, string>;
};

/**
 * The read-only preview of Visual mode for a text that the visual editor cannot keep intact. It
 * is the Markdown view of the task details, so the text looks as it does after a save.
 */
export function TaskDescriptionMarkdownPreview({
  markdown,
  renderContext,
  imageSource,
  issueImageContext,
  previews,
}: TaskDescriptionMarkdownPreviewProps): ReactElement {
  return (
    <div
      className="min-h-64 overflow-hidden rounded-md border border-input bg-card px-4 py-3 contain-inline-size"
      role="region"
      aria-label="Description preview"
    >
      <IssueMarkdownRenderer
        markdown={markdown}
        stripTaskDescriptionFrontMatter
        stagedTaskAssets={previews}
        {...(renderContext ? { taskAssetContext: renderContext } : {})}
        {...(imageSource ? { images: imageSource } : {})}
        {...(issueImageContext ? { issueImageContext } : {})}
      />
    </div>
  );
}
