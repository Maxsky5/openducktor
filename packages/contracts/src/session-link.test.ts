import { describe, expect, test } from "bun:test";
import {
  findSessionLinks,
  formatSessionId,
  formatSessionLink,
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

  test("accept browser and hash addresses and ignore other keys", () => {
    expect(
      parseSessionLink(
        "http://127.0.0.1:4000/sessions?workspace=ws-1&kind=workspace&session=chat-7&draft=x",
      ),
    ).toEqual(chatAddress);
    expect(
      parseSessionLink(
        "file:///app/index.html#/sessions?workspace=ws-1&kind=workspace&session=chat-7",
      ),
    ).toEqual(chatAddress);
  });

  test("reject malformed links", () => {
    expect(parseSessionLink("openducktor://session?workspace=ws-1&kind=task&task=t")).toBeNull();
    expect(parseSessionLink("https://example.com/other?workspace=ws-1")).toBeNull();
    expect(parseSessionLink("not a link")).toBeNull();
  });
});

describe("findSessionLinks", () => {
  const link = formatSessionLink(chatAddress);

  test("find Markdown links, autolinks, and bare links", () => {
    const text = `See [the chat](${link}), <${link}> and ${link}.`;
    const matches = findSessionLinks(text);
    expect(matches.map((match) => match.label)).toEqual(["the chat", null, null]);
    expect(matches.every((match) => match.href === link)).toBe(true);
    const last = matches[2];
    expect(last && text.slice(last.start, last.end)).toBe(link);
  });

  test("skip links in code spans and fences", () => {
    const text = `\`${link}\`\n\n\`\`\`\n${link}\n\`\`\`\nafter ${link}`;
    expect(findSessionLinks(text)).toHaveLength(1);
  });

  test("skip other URLs", () => {
    expect(findSessionLinks("https://example.com/sessions?x=1")).toEqual([]);
  });
});
