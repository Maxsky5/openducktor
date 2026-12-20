import { describe, expect, test } from "bun:test";
import { formatSessionLink, type SessionAddress } from "@openducktor/contracts";
import type { InlineCode } from "mdast";
import {
  findBareSessionLinks,
  findSessionLinks,
  parseInlineCodeSessionLink,
} from "./session-links";

const chatAddress: SessionAddress = {
  workspaceId: "ws-1",
  kind: "workspace",
  workspaceSessionId: "chat-7",
};

const link = formatSessionLink(chatAddress);

const inlineCode = (value: string, position?: InlineCode["position"]): InlineCode => {
  const node: InlineCode = { type: "inlineCode", value };
  if (position !== undefined) node.position = position;
  return node;
};

describe("parseInlineCodeSessionLink", () => {
  test.each([link, ` ${link} `, `\t${link}\t`])(
    "accept single-line standalone link %j",
    (value) => {
      expect(parseInlineCodeSessionLink(inlineCode(value))).toEqual({
        href: link,
        address: chatAddress,
      });
    },
  );

  test("reject multiline position even when CommonMark folded newlines to spaces", () => {
    expect(
      parseInlineCodeSessionLink(
        inlineCode(link, {
          start: { line: 1, column: 1, offset: 0 },
          end: { line: 3, column: 2, offset: link.length + 4 },
        }),
      ),
    ).toBeNull();
  });

  test.each([
    `\n${link}\n`,
    `\r\n${link}\r\n`,
    `\r${link}\r`,
    ` ${link}\n`,
    `\n${link} `,
    `see ${link}`,
    `${link} extra`,
    `odt_read_session({"session":"${link}"})`,
    `${link}><b>x</b>`,
    `<${link}>`,
    `${link}\u0000`,
    `${link}\u007f`,
    "https://example.com/sessions?workspace=ws-1&kind=workspace&session=chat-7",
  ])("reject multiline, mixed, or unsafe inline code %j", (value) => {
    expect(parseInlineCodeSessionLink(inlineCode(value))).toBeNull();
  });
});

describe("findBareSessionLinks", () => {
  test("find standalone bare links and skip backtick-prefixed or non-session URLs", () => {
    const text = `Go ${link}, not \`${link}\`, not my-${link}, and not https://example.com/?next=${link}.`;
    const matches = findBareSessionLinks(text);
    expect(matches).toHaveLength(1);
    expect(matches[0] && text.slice(matches[0].start, matches[0].end)).toBe(link);
  });

  test.each([`not \` ${link}`, `not \`\` ${link}`, `not \`see ${link}\``])(
    "skip bare link inside padded or paired backticks %j",
    (text) => {
      expect(findBareSessionLinks(text)).toEqual([]);
    },
  );
});

describe("findSessionLinks", () => {
  test("find Markdown links, autolinks, bare links, and standalone inline-code links", () => {
    const text = [
      `See [the chat](${link}), [\`the chat\`](${link}), [note][the chat](${link}), [ref chat][s], <${link}>, (${link}), "${link}", [${link}], \`${link}\`, \`\` ${link} \`\`, and ${link}.`,
      `[status][${link}], [done][\`${link}\`], [\`${link}\`][missing].`,
      `[s]: ${link}`,
    ].join("\n\n");
    const matches = findSessionLinks(text);
    expect(matches.every((match) => match.href === link)).toBe(true);
    expect(matches.map((match) => [text.slice(match.start, match.end), match.label])).toEqual([
      [`[the chat](${link})`, "the chat"],
      [`[\`the chat\`](${link})`, "the chat"],
      [`[the chat](${link})`, "the chat"],
      ["[ref chat][s]", "ref chat"],
      [`<${link}>`, null],
      [link, null],
      [link, null],
      [link, null],
      [`\`${link}\``, null],
      [`\`\` ${link} \`\``, null],
      [link, null],
      [link, null],
      [`\`${link}\``, null],
      [`\`${link}\``, null],
    ]);
  });

  test("keep exact source slices across nested lists, quotes, escapes, dollar prose, GFM tables, and bracketed/quoted web literals", () => {
    const text = [
      `- Outer\n  - Inner\n\n    Check \`${link}\``,
      `>\t\`${link}\``,
      `Typo \` here.\n\nSee \`${link}\` and \`other\`.`,
      `Use \\\` for code, see ${link}, \`${link}\`, or \\\\\`${link}\`.`,
      `See \\\`foo\\\` and ${link}.`,
      `See \`foo\` ${link}.`,
      `Run $review on ${link} then $build for $5 or $10.`,
      `| Link |\n| --- |\n| a \\| \`${link}\` and ${link} |`,
      `Check [docs: https://example.com] and ${link}`,
      `Contact [alice@example.com] and ${link}`,
      `Check "www.example.com" and ${link}`,
    ].join("\n\n");
    const matches = findSessionLinks(text);
    expect(matches.every((match) => match.href === link && match.label === null)).toBe(true);
    expect(matches.map((match) => text.slice(match.start, match.end))).toEqual([
      `\`${link}\``,
      `\`${link}\``,
      `\`${link}\``,
      link,
      `\`${link}\``,
      `\`${link}\``,
      link,
      link,
      link,
      `\`${link}\``,
      link,
      link,
      link,
      link,
    ]);
  });

  test("preserve exact offsets when text starts with a UTF-8 BOM", () => {
    const bare = `\uFEFFSee ${link}`;
    const bareMatches = findSessionLinks(bare);
    expect(bareMatches).toHaveLength(1);
    expect(bareMatches[0]).toMatchObject({ href: link, label: null, address: chatAddress });
    expect(bare.slice(bareMatches[0]!.start, bareMatches[0]!.end)).toBe(link);

    const code = `\uFEFF\`${link}\``;
    const codeMatches = findSessionLinks(code);
    expect(codeMatches).toHaveLength(1);
    expect(code.slice(codeMatches[0]!.start, codeMatches[0]!.end)).toBe(`\`${link}\``);

    const autolink = `\uFEFF<${link}>`;
    const autoMatches = findSessionLinks(autolink);
    expect(autoMatches).toHaveLength(1);
    expect(autoMatches[0]?.label).toBeNull();
    expect(autolink.slice(autoMatches[0]!.start, autoMatches[0]!.end)).toBe(`<${link}>`);
  });

  test("match incremental streaming scans to a full parse across paragraphs, lists, fences, and late definitions", () => {
    const chunks = [
      `Intro \`${link}\`.\n\n`,
      `First paragraph.\n\n`,
      `- item 1\n\n`,
      `  continuation \`${link}\`\n\n`,
      `Second paragraph\n`,
      `---\n\n`,
      `\`\`\`\n${link}\n`,
      `\`\`\`\n\n`,
      `Ref [later][s] and \`${link}`,
      `\`.\n\n`,
      `[s]: ${link}`,
    ];
    let streamed = "";
    for (const [index, chunk] of chunks.entries()) {
      streamed += chunk;
      const incremental = findSessionLinks(streamed);
      // A unique prefix guarantees a full parse without touching the streamed cache slot.
      const prefix = `Check ${index}:\n\n`;
      const full = findSessionLinks(`${prefix}${streamed}`).map((match) => ({
        ...match,
        start: match.start - prefix.length,
        end: match.end - prefix.length,
        slice: streamed.slice(match.start - prefix.length, match.end - prefix.length),
      }));
      expect(
        incremental.map((match) => ({
          ...match,
          slice: streamed.slice(match.start, match.end),
        })),
      ).toEqual(full);
    }
  });

  test("preserve preceding block context and interior BOMs during incremental streaming scans", () => {
    const cases: Array<[string, string]> = [
      [`intro ${link}\n\n${link}\nx\n2. x\n| - |\n      \`${link}\``, `\n    \`${link}\``],
      [`${link}\n\n\uFEFF\`\`\`\n\n`, link],
    ];
    for (const [index, [prefix, suffix]] of cases.entries()) {
      findSessionLinks(prefix);
      const full = `${prefix}${suffix}`;
      const incremental = findSessionLinks(full);
      const guard = `Uncached ${index}:\n\n`;
      const fresh = findSessionLinks(`${guard}${full}`).map((match) => ({
        ...match,
        start: match.start - guard.length,
        end: match.end - guard.length,
      }));
      expect(incremental).toEqual(fresh);
    }
  });

  test("skip links in fenced code, indented code, math, raw HTML, non-standalone code spans, escaped backticks, and unclosed backticks", () => {
    const text = [
      `\`see ${link}\``,
      `\`odt_read_session({"session":"${link}"})\``,
      `\`${link}><b>x</b>\``,
      `\`<${link}>\``,
      `\`[the chat](${link})\``,
      `\`\n${link}\n\``,
      `\\\`${link}\\\``,
      `\\\`see ${link}\\\``,
      `\`\`\`\n${link}\n\`${link}\`\n\`\`\``,
      `Example:\n\n    \`${link}\``,
      `- - -\n\n    \`${link}\``,
      `* * *\n    \`${link}\``,
      `# Heading\n    \`${link}\``,
      `Heading\n---\n    \`${link}\``,
      `-\t\t\`${link}\``,
      `- - \`\`\`\n    \`${link}\`\n    \`\`\``,
      `10. Item\n\n    ~~~\n    \`${link}\`\n    ~~~`,
      `10. Item\n\n    \`\`\`\n    \`${link}\`\n    \`\`\`\``,
      `- \`\`\`\n  \`${link}\`\n  \`\`\``,
      `> \`\`\`\n> \`${link}\`\n> \`\`\``,
      `> ~~~\n> \`${link}\`\n> ~~~`,
      `> \`\`\`\n> \`${link}\``,
      `$$\n${link}\n$$`,
      `Inline math $$${link}$$`,
      `<!-- ${link} -->`,
      `<div>\n${link}\n</div>`,
      `\`\`\`foo\`\`\` and ${link}`,
      `10. Streaming\n\n    \`\`\`\n    \`${link}\``,
    ].join("\n\n");
    const matches = findSessionLinks(text);
    expect(matches).toHaveLength(1);
    expect(matches[0] && text.slice(matches[0].start, matches[0].end)).toBe(link);
  });

  test.each([`streaming \`${link}`, `streaming \` ${link}`, `streaming \`\` ${link}`])(
    "skip unclosed streaming backtick span %j at the end of a paragraph",
    (text) => {
      expect(findSessionLinks(text)).toEqual([]);
    },
  );

  test.each([
    "http://localhost:57317/sessions?workspace=openducktor&kind=workspace&session=31b5d072-a824-4a43-aef2-3f8dbf122933",
    "https://example.com/sessions?x=1",
    `https://example.com/?next=${link}`,
    `[docs: https://example.com/?next=${link}]`,
    `[Open](https://example.com/?next=${link})`,
    `[${link}](https://example.com)`,
    `[\`${link}\`](https://example.com)`,
    `[\`${link}\`](https://example.com "Docs")`,
    `[\`${link}\`](https://en.wikipedia.org/wiki/Foo_(bar))`,
    `[\`${link}\`](<https://example.com/a b>)`,
    `[[v1] \`${link}\`](https://example.com)`,
    `[\`${link}\`][docs]\n\n[docs]: https://example.com`,
    `[\`${link}\`][]\n\n[\`${link}\`]: https://example.com`,
    `[\`${link}\`]\n\n[\`${link}\`]: https://example.com`,
    `[s]: \`${link}\``,
    `![\`${link}\`](https://example.com/a.png)`,
    `![Shot](${link})`,
    `[See ${link}](https://example.com)`,
    `[Open](\`${link}\`)`,
    `[Open]( \`${link}\` )`,
    `my-${link}`,
    `foo:${link}`,
  ])("skip non-standalone or other URL %s", (text) => {
    expect(findSessionLinks(text)).toEqual([]);
  });
});
