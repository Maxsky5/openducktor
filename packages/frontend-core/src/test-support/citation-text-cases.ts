/**
 * Markdown that both clients must turn into the same citation text, so a citation from one client
 * opens on the other. Matching ignores whitespace, so `text` gives the characters in order and its
 * whitespace does not count. Math counts as its TeX source, and code language labels, images,
 * Mermaid diagrams, HTML tags, HTML blocks, and footnote numbers do not count.
 */
export const CITATION_TEXT_CASES: readonly { name: string; markdown: string; text: string }[] = [
  {
    name: "inline formatting",
    markdown: "Run **the build**, then _check_ [the log](https://a.dev) and `bun test`.",
    text: "Run the build, then check the log and bun test.",
  },
  {
    name: "a code fence with a language",
    markdown: "Intro text\n\n```typescript\nconst a = 1;\n```\n\nAfter the code.",
    text: "Intro text const a = 1; After the code.",
  },
  {
    name: "inline and display math",
    markdown: "Area $a^2$ grows.\n\n$$\ny = mx + b\n$$\n\nThen stop.",
    text: "Area a^2 grows. y = mx + b Then stop.",
  },
  {
    name: "headings, lists, and quotes",
    markdown: "## Plan\n\n1. First step\n2. Second step\n\n- A point\n\n> A quote",
    text: "Plan First step Second step A point A quote",
  },
  {
    name: "a table",
    markdown: "| Name | Size |\n| --- | --- |\n| a.ts | 12 |",
    text: "Name Size a.ts 12",
  },
  {
    name: "a file link with a path label",
    markdown: "Read [src/auth.ts](src/auth.ts) now.",
    text: "Read src/auth.ts now.",
  },
  {
    name: "an image in a paragraph",
    markdown: "See ![a chart](chart.png) above.",
    text: "See above.",
  },
  {
    name: "inline and block HTML",
    markdown: "Before <b>bold</b> after.\n\n<div>A block</div>\n\nThe end.",
    text: "Before bold after. The end.",
  },
  {
    name: "a footnote",
    markdown: "Read this[^1] now.\n\n[^1]: The note.",
    text: "Read this now. The note.",
  },
  {
    name: "a Mermaid diagram",
    markdown: "Before.\n\n```mermaid\ngraph TD\nA-->B\n```\n\nAfter.",
    text: "Before. After.",
  },
];
