import { Editor, type JSONContent } from "@tiptap/core";
import { splitTaskDescriptionFrontMatter } from "@openducktor/frontend-core/tasks/description/task-description-front-matter";
import {
  canonicalRendererMathSemantics,
  canonicalRendererOrderedListSemantics,
  findUnsupportedSyntax,
  hasEquivalentCanonicalRendererSemantics,
  type MarkdownMathSemantic,
  type MarkdownOrderedListSemantic,
  type VisualMarkdownCompatibility,
} from "./task-description-markdown-compatibility";
import { createTaskDescriptionMarkdownExtensions } from "./task-description-markdown-extensions";

const readMarkdownEditor = <Value>(body: string, read: (editor: Editor) => Value): Value => {
  const editor = new Editor({
    element: null,
    extensions: createTaskDescriptionMarkdownExtensions(),
    content: body,
    contentType: "markdown",
  });
  try {
    return read(editor);
  } finally {
    editor.destroy();
  }
};

const visualEditorMathSemantics = (tree: JSONContent): MarkdownMathSemantic[] => {
  const semantics: MarkdownMathSemantic[] = [];

  const collect = (node: JSONContent): void => {
    if (node.type === "blockMath") {
      semantics.push({ kind: "block", value: String(node.attrs?.latex ?? "") });
    } else if (node.type === "inlineMath") {
      semantics.push({ kind: "inline", value: String(node.attrs?.latex ?? "") });
    }
    node.content?.forEach(collect);
  };

  collect(tree);
  return semantics;
};

const orderedListsInVisualTree = (node: JSONContent): MarkdownOrderedListSemantic[] => {
  if (node.type === "orderedList") {
    return [
      {
        start: Number(node.attrs?.start ?? 1),
        items: (node.content ?? []).map((item) => ({
          lists: (item.content ?? []).flatMap(orderedListsInVisualTree),
        })),
      },
    ];
  }
  return (node.content ?? []).flatMap(orderedListsInVisualTree);
};

export const assessVisualMarkdownCompatibility = (
  markdown: string,
): VisualMarkdownCompatibility => {
  const frontMatter = splitTaskDescriptionFrontMatter(markdown);
  if (frontMatter.kind === "malformed") {
    return {
      compatible: false,
      reason: `Close the leading ${frontMatter.syntax} front matter with a ${frontMatter.closingDelimiter} line before using Visual mode.`,
    };
  }
  const unsupportedReason = findUnsupportedSyntax(frontMatter.body);
  if (unsupportedReason !== undefined) return { compatible: false, reason: unsupportedReason };

  try {
    const { canonicalBody, originalTree } = readMarkdownEditor(frontMatter.body, (editor) => ({
      canonicalBody: editor.getMarkdown(),
      originalTree: editor.getJSON(),
    }));
    const canonicalTree = readMarkdownEditor(canonicalBody, (editor) => editor.getJSON());
    const visualMath = visualEditorMathSemantics(originalTree);
    const rendererMath = canonicalRendererMathSemantics(frontMatter.body);
    if (JSON.stringify(visualMath) !== JSON.stringify(rendererMath)) {
      return {
        compatible: false,
        reason:
          "Block math delimiters do not have the same meaning in Visual mode and the canonical renderer. Keep this source in Markdown mode and pair each standalone $$ delimiter.",
      };
    }
    const visualOrderedLists = orderedListsInVisualTree(originalTree);
    const rendererOrderedLists = canonicalRendererOrderedListSemantics(frontMatter.body);
    if (JSON.stringify(visualOrderedLists) !== JSON.stringify(rendererOrderedLists)) {
      return {
        compatible: false,
        reason:
          "Nested ordered lists that start with a number other than 1 need a blank line before the nested list to match the canonical renderer.",
      };
    }
    if (JSON.stringify(originalTree) !== JSON.stringify(canonicalTree)) {
      return {
        compatible: false,
        reason:
          "This Markdown cannot be preserved by Visual mode. Keep it in Markdown mode or simplify the source form.",
      };
    }
    if (!hasEquivalentCanonicalRendererSemantics(frontMatter.body, canonicalBody)) {
      return {
        compatible: false,
        reason:
          "This Markdown changes meaning in the canonical renderer after Visual editing. Keep it in Markdown mode or simplify the source form.",
      };
    }
  } catch {
    return {
      compatible: false,
      reason:
        "This Markdown cannot be parsed safely by Visual mode. Keep it in Markdown mode or fix the source.",
    };
  }

  return { compatible: true };
};
