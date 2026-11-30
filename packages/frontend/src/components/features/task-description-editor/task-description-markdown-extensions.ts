import type {
  AnyExtension,
  JSONContent,
  MarkdownParseHelpers,
  MarkdownRendererHelpers,
  MarkdownToken,
  MarkdownTokenizer,
  RenderContext,
} from "@tiptap/core";
import { CodeBlock } from "@tiptap/extension-code-block";
import Image from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import { getListMarker, ListItem, OrderedList, TaskItem, TaskList } from "@tiptap/extension-list";
import { Mathematics } from "@tiptap/extension-mathematics";
import { TableKit } from "@tiptap/extension-table";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { z } from "zod";

const requireMarkdownHook = <Hook>(
  extensionName: string,
  hookName: string,
  hook: Hook | undefined,
): Hook => {
  if (hook === undefined) {
    throw new Error(
      `TipTap 3.30.0 ${extensionName}.${hookName} is required by the task-description Markdown dialect. Align all TipTap packages before starting the editor.`,
    );
  }
  return hook;
};

const defaultListItemParseMarkdown = requireMarkdownHook(
  "ListItem",
  "parseMarkdown",
  ListItem.config.parseMarkdown,
);
const defaultListItemRenderMarkdown = requireMarkdownHook(
  "ListItem",
  "renderMarkdown",
  ListItem.config.renderMarkdown,
);
const defaultOrderedListParseMarkdown = requireMarkdownHook(
  "OrderedList",
  "parseMarkdown",
  OrderedList.config.parseMarkdown,
);
const defaultTaskItemParseMarkdown = requireMarkdownHook(
  "TaskItem",
  "parseMarkdown",
  TaskItem.config.parseMarkdown,
);

export const TaskDescriptionImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      title: { default: null },
    };
  },
});

const isEmptyParagraph = (node: JSONContent | undefined): boolean =>
  node?.type === "paragraph" && (!node.content || node.content.length === 0);

// A list item must start with a paragraph. TipTap puts an empty paragraph before a leading block,
// and the Markdown puts that block on the marker line.
const startsWithBlock = (content: JSONContent[]): boolean =>
  isEmptyParagraph(content[0]) && content[1] !== undefined && content[1].type !== "paragraph";

const ensureLeadingMathParagraph = (node: JSONContent) => {
  if (node.type !== "listItem" || node.content?.[0]?.type !== "blockMath") {
    return node;
  }
  return {
    ...node,
    content: [{ type: "paragraph" }, ...(node.content ?? [])],
  };
};

const ensureOrderedListMathParagraphs = (
  parsed: JSONContent | JSONContent[],
): JSONContent | JSONContent[] => {
  const ensureNode = (node: JSONContent) => {
    if (node.type !== "orderedList" || !node.content) {
      return node;
    }
    return {
      ...node,
      content: node.content.map(ensureLeadingMathParagraph),
    };
  };
  return Array.isArray(parsed) ? parsed.map(ensureNode) : ensureNode(parsed);
};

type BlockMathSequence = {
  values: string[];
  trailingSource?: string;
};

const parseLeadingBlockMathSequence = (source: string): BlockMathSequence | undefined => {
  const lines = source.replaceAll("\r\n", "\n").split("\n");
  const values: string[] = [];
  let index = 0;

  while (lines[index]?.trim() === "$$") {
    index += 1;
    const body: string[] = [];
    while (index < lines.length && lines[index]?.trim() !== "$$") {
      body.push(lines[index] ?? "");
      index += 1;
    }
    if (lines[index]?.trim() !== "$$") {
      return undefined;
    }
    values.push(body.join("\n"));
    index += 1;
    while (lines[index]?.trim() === "") {
      index += 1;
    }
  }

  if (values.length === 0) {
    return undefined;
  }
  const trailingSource = lines.slice(index).join("\n").trim();
  return trailingSource ? { values, trailingSource } : { values };
};

const tokenSource = (token: MarkdownToken): string => token.raw ?? token.text ?? "";

const listItemSource = (token: MarkdownToken): string | undefined => {
  const lines = tokenSource(token).replaceAll("\r\n", "\n").split("\n");
  const opening = lines[0]?.match(/^([ \t]*(?:[-+*]|\d+[.)])[ \t]+)(.*)$/);
  if (!opening) {
    return undefined;
  }

  const continuationWidth = opening[1]?.length ?? 0;
  return [
    opening[2] ?? "",
    ...lines.slice(1).map((line) => {
      const leadingWhitespace = line.length - line.trimStart().length;
      return line.slice(Math.min(leadingWhitespace, continuationWidth));
    }),
  ].join("\n");
};

// TipTap's ordered-list tokenizer does not honor GFM fence and nested-item boundaries.
// Let Marked's built-in GFM list tokenizer own numeric ordered lists instead.
const taskDescriptionOrderedListTokenizer: MarkdownTokenizer = {
  name: "orderedList",
  level: "block",
  start: () => -1,
  tokenize: () => undefined,
};

const orderedListStart = (token: MarkdownToken): number | undefined => {
  const match = tokenSource(token).match(/^[ \t]*(\d{1,9})[.)][ \t]+/);
  return match?.[1] === undefined ? undefined : Number(match[1]);
};

const preserveOrderedListStart = (
  parsed: JSONContent | JSONContent[],
  start: number | undefined,
): JSONContent | JSONContent[] => {
  if (start === undefined) {
    return parsed;
  }

  const preserve = (node: JSONContent): JSONContent =>
    node.type === "orderedList" ? { ...node, attrs: { ...node.attrs, start } } : node;
  return Array.isArray(parsed) ? parsed.map(preserve) : preserve(parsed);
};

// TipTap leaves one list-indent space on prose after a second block-math token.
// Remove only that paragraph-start artifact before parsing the trailing tokens.
const trimParagraphTokenStart = (token: MarkdownToken) => {
  if (token.type !== "paragraph") {
    return token;
  }

  const inlineTokens = Array.isArray(token.tokens) ? [...token.tokens] : undefined;
  if (inlineTokens?.[0]) {
    const firstToken: MarkdownToken = { ...inlineTokens[0] };
    if (inlineTokens[0].raw !== undefined) {
      firstToken.raw = inlineTokens[0].raw.trimStart();
    }
    if (inlineTokens[0].text !== undefined) {
      firstToken.text = inlineTokens[0].text.trimStart();
    }
    inlineTokens[0] = firstToken;
  }
  const trimmedToken: MarkdownToken = { ...token };
  if (token.raw !== undefined) {
    trimmedToken.raw = token.raw.trimStart();
  }
  if (token.text !== undefined) {
    trimmedToken.text = token.text.trimStart();
  }
  if (inlineTokens !== undefined) {
    trimmedToken.tokens = inlineTokens;
  }
  return trimmedToken;
};

const findTrailingTokens = (
  tokens: MarkdownToken[],
  trailingSource: string | undefined,
  tokenKind: string,
): MarkdownToken[] => {
  if (!trailingSource) {
    return [];
  }

  let suffix = "";
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const token = tokens[index];
    if (!token) {
      continue;
    }
    suffix = `${tokenSource(token)}${suffix}`;
    if (suffix.trim() === trailingSource) {
      const trailingTokens = tokens.slice(index);
      const first = trailingTokens[0];
      return first ? [trimParagraphTokenStart(first), ...trailingTokens.slice(1)] : trailingTokens;
    }
  }

  throw new Error(
    `TipTap 3.30.0 ${tokenKind} tokens do not expose the trailing Markdown after block math. Align all TipTap packages before starting the editor.`,
  );
};

const withLeadingListItemMathTokens = (token: MarkdownToken) => {
  const itemSource = listItemSource(token);
  if (itemSource === undefined) {
    return token;
  }
  const sequence = parseLeadingBlockMathSequence(itemSource);
  if (!sequence) {
    return token;
  }

  const trailingTokens = findTrailingTokens(
    Array.isArray(token.tokens) ? token.tokens : [],
    sequence.trailingSource,
    "list-item",
  );
  return {
    ...token,
    tokens: [
      ...sequence.values.map((latex) => ({
        type: "blockMath",
        raw: `$$\n${latex}\n$$`,
        latex,
        tokens: [],
      })),
      ...trailingTokens,
    ],
  };
};

// TipTap's OrderedList parser reads item tokens directly and bypasses ListItem.parseMarkdown.
// Convert Marked's first text token to a paragraph so TipTap uses its inline token stream.
const withOrderedListItemParagraphTokens = (
  token: MarkdownToken,
  helpers: MarkdownParseHelpers,
) => {
  if (!Array.isArray(token.items)) {
    return token;
  }

  const tokenizeInline = requireMarkdownHook(
    "MarkdownParseHelpers",
    "tokenizeInline",
    helpers.tokenizeInline,
  );
  return {
    ...token,
    items: token.items.map((item) => {
      const firstToken = item.tokens?.[0];
      if (firstToken?.type !== "text") {
        return item;
      }
      return {
        ...item,
        tokens: [
          {
            ...firstToken,
            type: "paragraph",
            tokens: tokenizeInline(firstToken.text ?? firstToken.raw ?? ""),
          },
          ...(item.tokens?.slice(1) ?? []),
        ],
      };
    }),
  };
};

const parseLeadingTaskItemMath = (
  token: MarkdownToken,
  helpers: MarkdownParseHelpers,
): JSONContent | undefined => {
  // TipTap joins the paragraph continuation lines after the marker line into `mainContent`.
  const mainContent = token.mainContent ?? "";
  if (mainContent.split("\n", 1)[0]?.trim() !== "$$") {
    return undefined;
  }

  const nestedTokens = token.nestedTokens ?? [];
  const nestedSource = nestedTokens.map(tokenSource).join("");
  const sequence = parseLeadingBlockMathSequence(`${mainContent}\n${nestedSource}`);
  if (!sequence) {
    return undefined;
  }

  const content = [
    helpers.createNode("paragraph", {}, []),
    ...sequence.values.map((latex) => helpers.createNode("blockMath", { latex })),
  ];
  if (sequence.trailingSource) {
    content.push(
      ...helpers.parseChildren(
        findTrailingTokens(nestedTokens, sequence.trailingSource, "task-item"),
      ),
    );
  }

  return helpers.createNode("taskItem", { checked: Boolean(token.checked) }, content);
};

const renderListItem = (
  node: JSONContent,
  helpers: MarkdownRendererHelpers,
  prefix: string,
  continuationWidth = prefix.length,
): string => {
  const content = node.content ?? [];
  const firstIndex = startsWithBlock(content) ? 1 : 0;
  const first = content[firstIndex];
  const renderedFirst = first ? helpers.renderChildren([first]) : "";
  const continuation = " ".repeat(continuationWidth);
  let output = renderedFirst
    .split("\n")
    .map((line, index) => `${index === 0 ? prefix : continuation}${line}`)
    .join("\n");

  for (const [index, child] of content.entries()) {
    if (index <= firstIndex) {
      continue;
    }
    const renderedChild = helpers.renderChildren([child]);
    const nestedList =
      child.type === "bulletList" || child.type === "orderedList" || child.type === "taskList";
    const nestedOrderedListNeedsBlank =
      child.type === "orderedList" && Number(child.attrs?.start ?? 1) !== 1;
    const separator = nestedList && !nestedOrderedListNeedsBlank ? "\n" : "\n\n";
    output += `${separator}${renderedChild
      .split("\n")
      .map((line) => `${continuation}${line}`)
      .join("\n")}`;
  }
  return output;
};

const listItemPrefix = (context: RenderContext): string => {
  if (context.parentType !== "orderedList") {
    return "- ";
  }
  const start = Number(context.meta?.parentAttrs?.start ?? 1);
  const rawType = context.meta?.parentAttrs?.type;
  const typeResult = z.string().safeParse(rawType);
  const type = typeResult.success ? typeResult.data : undefined;
  return getListMarker(type, start - 1 + context.index, ". ");
};

const TaskDescriptionListItem = ListItem.extend({
  parseMarkdown(token, helpers) {
    // TipTap turns a leading heading into a paragraph, which changes the meaning of the Markdown.
    if (token.type === "list_item" && token.tokens?.[0]?.type === "heading") {
      const parseBlockChildren = helpers.parseBlockChildren ?? helpers.parseChildren;
      return {
        type: "listItem",
        content: [{ type: "paragraph", content: [] }, ...parseBlockChildren(token.tokens)],
      };
    }
    const parsed = defaultListItemParseMarkdown.call(
      this,
      withLeadingListItemMathTokens(token),
      helpers,
    );
    return Array.isArray(parsed)
      ? parsed.map(ensureLeadingMathParagraph)
      : ensureLeadingMathParagraph(parsed);
  },

  renderMarkdown(node, helpers, context) {
    const content = node.content ?? [];
    const needsDialectRenderer =
      context.parentType === "orderedList" ||
      startsWithBlock(content) ||
      content.some((child) => child.type === "blockMath" || child.type === "codeBlock");
    return needsDialectRenderer
      ? renderListItem(node, helpers, listItemPrefix(context))
      : defaultListItemRenderMarkdown.call(this, node, helpers, context);
  },
});

const TaskDescriptionOrderedList = OrderedList.extend({
  markdownTokenizer: taskDescriptionOrderedListTokenizer,

  parseMarkdown(token, helpers) {
    const parsed = ensureOrderedListMathParagraphs(
      defaultOrderedListParseMarkdown.call(
        this,
        withOrderedListItemParagraphTokens(token, helpers),
        helpers,
      ),
    );
    return preserveOrderedListStart(parsed, orderedListStart(token));
  },
});

export const TaskDescriptionTaskItem = TaskItem.extend({
  parseMarkdown(token, helpers) {
    return (
      parseLeadingTaskItemMath(token, helpers) ??
      defaultTaskItemParseMarkdown.call(this, token, helpers)
    );
  },

  renderMarkdown(node, helpers) {
    const prefix = `- [${node.attrs?.checked ? "x" : " "}] `;
    return renderListItem(node, helpers, prefix, 2);
  },
});

export function createTaskDescriptionMarkdownExtensions({
  codeBlock = CodeBlock,
  image = TaskDescriptionImage,
  taskItem = TaskDescriptionTaskItem,
  mathematics = Mathematics,
}: {
  codeBlock?: AnyExtension;
  image?: AnyExtension;
  taskItem?: AnyExtension;
  mathematics?: AnyExtension;
} = {}): AnyExtension[] {
  return [
    StarterKit.configure({ codeBlock: false, link: false, listItem: false, orderedList: false }),
    Link.configure({ openOnClick: false }),
    codeBlock,
    TaskList,
    TaskDescriptionOrderedList,
    TaskDescriptionListItem,
    taskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: false } }),
    image.configure({ allowBase64: false }),
    mathematics,
    Markdown.configure({ markedOptions: { gfm: true } }),
  ];
}
