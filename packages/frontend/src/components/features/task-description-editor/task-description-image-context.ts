import type { TaskAssetRenderContext } from "@openducktor/contracts";
import { createContext } from "react";
import type { IssueImageContext } from "@/components/features/issue-source/github-issue-image";
import type { MarkdownImageSource } from "@/components/ui/markdown-host-image-kind";

export type MarkdownImageProps = {
  src: string;
  alt: string;
  title: string | undefined;
  className: string;
};

export const TaskDescriptionImageContext = createContext<{
  previews: ReadonlyMap<string, string>;
  renderContext: Omit<TaskAssetRenderContext, "assetId"> | null;
  issueImageContext?: IssueImageContext | undefined;
  /** Images that the host of the editor loads, such as the local images of a Markdown file. */
  imageSource?: MarkdownImageSource | undefined;
}>({ previews: new Map(), renderContext: null });
