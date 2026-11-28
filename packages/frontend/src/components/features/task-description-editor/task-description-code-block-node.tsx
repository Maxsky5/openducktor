import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import {
  CODE_HIGHLIGHT_FAILURE_CLASS_NAME,
  codeHighlightFailureText,
  useCodeHighlighter,
} from "@/components/ui/markdown-code";
import { MarkdownMermaid } from "@/components/ui/markdown-mermaid";
import { codeBlockLanguage } from "./task-description-code-highlight";

/**
 * A code block uses the code frame of the Markdown view. A block with a language loads the code
 * highlighter, and `TaskDescriptionCodeHighlight` colors its code. A Mermaid block also shows its
 * diagram.
 */
export function TaskDescriptionCodeBlockNode({ node }: ReactNodeViewProps) {
  const language = codeBlockLanguage(node);
  const highlighter = useCodeHighlighter(language !== null);
  const source = (
    <>
      <pre>
        <NodeViewContent<"code"> as="code" style={{ whiteSpace: "pre" }} />
      </pre>
      {highlighter.status === "failed" ? (
        <p className={CODE_HIGHLIGHT_FAILURE_CLASS_NAME} contentEditable={false}>
          {codeHighlightFailureText(highlighter.message)}
        </p>
      ) : null}
    </>
  );

  if (language !== "mermaid") {
    return <NodeViewWrapper data-markdown="code-block">{source}</NodeViewWrapper>;
  }

  return (
    <NodeViewWrapper>
      <div data-markdown="code-block">
        <div className="border-b border-border px-3.5 py-1.5 text-xs font-medium text-muted-foreground">
          Mermaid source
        </div>
        {source}
      </div>
      <MarkdownMermaid source={node.textContent} />
    </NodeViewWrapper>
  );
}
