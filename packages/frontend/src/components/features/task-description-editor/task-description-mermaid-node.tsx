import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { MarkdownMermaid } from "@/components/ui/markdown-mermaid";

/** A code block uses the code frame of the Markdown view. A Mermaid block also shows its diagram. */
export function TaskDescriptionMermaidNode({ node }: ReactNodeViewProps) {
  const source = (
    <pre>
      <NodeViewContent<"code"> as="code" style={{ whiteSpace: "pre" }} />
    </pre>
  );

  if (node.attrs.language !== "mermaid") {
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
