import { ShortcutScope } from "@/features/shortcuts/shortcut-controls";
import { useLocalShortcuts } from "@/features/shortcuts/use-local-shortcuts";
import type { TaskAssetRenderContext } from "@openducktor/contracts";
import { type MouseEvent, memo, type ReactElement, useRef } from "react";
import { CopyIconButton } from "@/components/ui/copy-icon-button";
import {
  IssueMarkdownRenderer,
  type IssueImageContext,
} from "@/components/features/issue-source/issue-markdown-renderer";
import { buildCopyPreview } from "@/lib/copy-preview";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";

type TaskDetailsMarkdownContentProps = {
  /** Markdown with content. The caller shows the empty state. */
  markdown: string;
  taskAssetContext?: Omit<TaskAssetRenderContext, "assetId">;
  issueImageContext?: IssueImageContext;
};

export const TaskDetailsMarkdownContent = memo(function TaskDetailsMarkdownContent({
  markdown,
  taskAssetContext,
  issueImageContext,
}: TaskDetailsMarkdownContentProps): ReactElement {
  const { copied, copyToClipboard } = useCopyToClipboard({
    getSuccessDescription: buildCopyPreview,
    errorLogContext: "TaskDetailsMarkdownContent",
  });

  const shortcutRoot = useRef<HTMLDivElement>(null);
  const copyContent = () => void copyToClipboard(markdown);
  const shortcutOwner = useLocalShortcuts(
    shortcutRoot,
    [
      {
        id: "content-copy" as const,
        run: copyContent,
        disabledReason: null,
      },
    ],
    '[class~="group/card"]',
  );
  const handleCopy = (e: MouseEvent<HTMLButtonElement>): void => {
    e.stopPropagation();
    e.preventDefault();
    copyContent();
  };

  return (
    <ShortcutScope owners={[shortcutOwner]}>
      <div ref={shortcutRoot} className="relative">
        <div className="max-h-84 overflow-y-auto pr-9">
          <IssueMarkdownRenderer
            markdown={markdown}
            variant="document"
            stripTaskDescriptionFrontMatter
            {...(taskAssetContext ? { taskAssetContext } : {})}
            {...(issueImageContext ? { issueImageContext } : {})}
          />
        </div>
        <CopyIconButton
          shortcutId="content-copy"
          copied={copied}
          ariaLabel="Copy description content"
          className="absolute top-2 right-2 z-10"
          onClick={handleCopy}
        />
      </div>
    </ShortcutScope>
  );
});
