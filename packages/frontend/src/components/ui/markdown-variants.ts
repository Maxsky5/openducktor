import { cn } from "@/lib/utils";
import { CHECKBOX_CLASS_NAME } from "./checkbox";

export type MarkdownRendererVariant = "compact" | "document";

/**
 * The text styles of each view variant. `markdown.css` styles the parts that Words adds, such as
 * code blocks.
 */
export const MARKDOWN_CLASSES = {
  compact: cn(
    "markdown-body prose prose-sm max-w-none text-[13px] leading-relaxed text-foreground",
    "prose-headings:my-1 prose-headings:text-sm prose-headings:font-semibold prose-headings:text-foreground",
    "prose-p:my-1 prose-ul:my-1 prose-ol:my-1 prose-li:my-0",
    "prose-strong:text-foreground prose-em:text-foreground prose-li:text-foreground",
    "prose-hr:border-input prose-th:border-input prose-td:border-input",
    "prose-code:font-medium prose-code:before:content-none prose-code:after:content-none",
    "prose-blockquote:my-2 prose-blockquote:border-input prose-blockquote:bg-muted/30 prose-blockquote:px-3 prose-blockquote:py-1 prose-blockquote:text-foreground",
  ),
  document: cn(
    "markdown-body prose max-w-none text-sm leading-relaxed text-foreground",
    "prose-headings:text-foreground prose-headings:font-semibold",
    "prose-p:my-2 prose-ul:my-2 prose-ol:my-2 prose-li:my-0.5",
    "prose-strong:text-foreground prose-em:text-foreground prose-li:text-foreground",
    "prose-hr:my-4 prose-hr:border-input",
    "prose-table:my-3 prose-th:border-input prose-td:border-input prose-td:wrap-anywhere",
    "prose-code:font-medium prose-code:before:content-none prose-code:after:content-none",
    "prose-blockquote:border-input prose-blockquote:bg-muted/30 prose-blockquote:px-3 prose-blockquote:py-1 prose-blockquote:text-foreground",
  ),
} satisfies Record<MarkdownRendererVariant, string>;

/** The checkbox of a GFM task item, in the views and in the visual editor. */
export const TASK_CHECKBOX_CLASS_NAME = cn(CHECKBOX_CLASS_NAME, "border-muted-foreground/60");

/** The note below a code block when the code highlighter did not load. */
export const CODE_HIGHLIGHT_FAILURE_CLASS_NAME =
  "m-0 border-t border-border px-3.5 py-2 text-[11px] text-muted-foreground";

export const codeHighlightFailureText = (message: string): string =>
  `Syntax highlighting unavailable: ${message}`;

/** Shared frame for inline host and local images inside Markdown views. */
export const MARKDOWN_IMAGE_CLASS_NAME =
  "my-2 block max-h-96 w-auto max-w-full cursor-zoom-in rounded-lg border border-border/70 bg-muted/30 object-contain";

/** Typed DOM attributes written by local Markdown images and read when opening the lightbox. */
export const LOCAL_IMAGE_PATH_ATTR = "data-local-image-path";
export const IMAGE_MEDIA_TYPE_ATTR = "data-image-media-type";
