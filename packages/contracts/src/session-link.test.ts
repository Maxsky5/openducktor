import { describe, expect, test } from "bun:test";
import {
  findSessionLinks,
  formatSessionId,
  formatSessionLink,
  mayHoldSessionLink,
  parseSessionId,
  parseSessionLink,
  type SessionAddress,
} from "./session-link";

const taskAddress: SessionAddress = {
  workspaceId: "ws-1",
  kind: "task",
  taskId: "odt:42 a",
  role: "build",
  externalSessionId: "ses_9",
};
const chatAddress: SessionAddress = {
  workspaceId: "ws-1",
  kind: "workspace",
  workspaceSessionId: "chat-7",
};

describe("session IDs", () => {
  test("round-trip task and chat IDs with encoded components", () => {
    expect(formatSessionId(taskAddress)).toBe("task:odt%3A42%20a:ses_9");
    expect(parseSessionId(formatSessionId(taskAddress))).toEqual({
      kind: "task",
      taskId: "odt:42 a",
      externalSessionId: "ses_9",
    });
    expect(parseSessionId("chat:chat-7")).toEqual({
      kind: "workspace",
      workspaceSessionId: "chat-7",
    });
  });

  test("reject other values", () => {
    expect(parseSessionId("ses_9")).toBeNull();
    expect(parseSessionId("task:only-one")).toBeNull();
    expect(parseSessionId("chat:")).toBeNull();
    expect(parseSessionId("task:%E0%A4%A:x")).toBeNull();
  });
});

describe("session links", () => {
  test("round-trip the app link", () => {
    const link = formatSessionLink(taskAddress);
    expect(link).toBe(
      "openducktor://session?workspace=ws-1&kind=task&task=odt%3A42+a&session=ses_9&agent=build",
    );
    expect(parseSessionLink(link)).toEqual(taskAddress);
    expect(parseSessionLink(formatSessionLink(chatAddress))).toEqual(chatAddress);
  });

  test("ignore other query keys on openducktor links", () => {
    expect(
      parseSessionLink(
        "openducktor://session?workspace=ws-1&kind=workspace&session=chat-7&extra=1",
      ),
    ).toEqual(chatAddress);
  });

  test.each([
    "http://localhost:57317/sessions?workspace=openducktor&kind=workspace&session=31b5d072-a824-4a43-aef2-3f8dbf122933",
    "http://127.0.0.1:4000/sessions?workspace=ws-1&kind=workspace&session=chat-7&draft=x",
    "https://app.openducktor.dev/sessions?workspace=ws-1&kind=workspace&session=chat-7",
    "http://127.0.0.1:4000/#/sessions?workspace=ws-1&kind=workspace&session=chat-7",
    "file:///app/index.html#/sessions?workspace=ws-1&kind=workspace&session=chat-7",
  ])("reject non-openducktor session URL %s", (url) => {
    expect(parseSessionLink(url)).toBeNull();
    expect(mayHoldSessionLink(url)).toBe(false);
    expect(findSessionLinks(`[Session](${url}) and ${url}`)).toEqual([]);
  });

  test("reject malformed links", () => {
    expect(parseSessionLink("openducktor://session?workspace=ws-1&kind=task&task=t")).toBeNull();
    expect(
      parseSessionLink("openducktor://session?workspace=ws-1&kind=workspace&session=chat-7 extra"),
    ).toBeNull();
    expect(parseSessionLink("https://example.com/other?workspace=ws-1")).toBeNull();
    expect(parseSessionLink("not a link")).toBeNull();
  });
});

describe("findSessionLinks", () => {
  const link = formatSessionLink(chatAddress);

  test("find Markdown links, autolinks, and bare links", () => {
    const text = `See [the chat](${link}), <${link}>, (${link}), "${link}", [${link}], and ${link}.`;
    const matches = findSessionLinks(text);
    expect(matches.map((match) => match.label)).toEqual(["the chat", null, null, null, null, null]);
    expect(matches.every((match) => match.href === link)).toBe(true);
    const last = matches.at(-1);
    expect(last && text.slice(last.start, last.end)).toBe(link);
  });

  test("skip links in code spans and fences", () => {
    const text = `\`${link}\`\n\n\`\`\`\n${link}\n\`\`\`\nafter ${link}`;
    expect(findSessionLinks(text)).toHaveLength(1);
  });

  test.each([
    "https://example.com/sessions?x=1",
    `https://example.com/?next=${link}`,
    `[Open](https://example.com/?next=${link})`,
    `[${link}](https://example.com)`,
    `[See ${link}](https://example.com)`,
    `my-${link}`,
    `foo:${link}`,
  ])("skip non-standalone or other URL %s", (text) => {
    expect(findSessionLinks(text)).toEqual([]);
  });
});
