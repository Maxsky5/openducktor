import { CodeBlock } from "@tiptap/extension-code-block";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import { codeHighlighter } from "@/components/ui/markdown-code";
import { MarkdownMermaid } from "@/components/ui/markdown-mermaid";
import {
  CODE_HIGHLIGHT_FAILURE_CLASS_NAME,
  codeHighlightFailureText,
} from "@/components/ui/markdown-variants";
import { codeBlockLanguage, createCodeHighlightPlugin } from "./task-description-code-highlight";

/**
 * A code block uses the code frame of the Markdown view. A block with a language starts the load
 * of the code highlighter, and the highlight plugin colors its code. A Mermaid block also shows
 * its diagram.
 */
function CodeBlockNode({ node }: ReactNodeViewProps) {
  const language = codeBlockLanguage(node);
  const highlighter = codeHighlighter.useModule(language !== null);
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

/** The code block of the visual editor, in the code frame and colors of the Markdown view. */
export const VisualCodeBlock = CodeBlock.extend({
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockNode);
  },
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), createCodeHighlightPlugin()];
  },
});
