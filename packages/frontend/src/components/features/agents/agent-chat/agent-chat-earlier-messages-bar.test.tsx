import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AgentChatEarlierMessagesBar } from "./agent-chat-earlier-messages-bar";

afterEach(cleanup);

describe("AgentChatEarlierMessagesBar", () => {
  test("renders load button, loading indicator, and retryable error states", () => {
    const onLoadEarlier = mock(() => {});
    const { rerender } = render(
      <AgentChatEarlierMessagesBar
        pagination={{
          hasEarlier: true,
          nextBeforeMessageId: "m-10",
          loadingEarlier: false,
          earlierError: null,
        }}
        onLoadEarlier={onLoadEarlier}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Load earlier messages" }));
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);

    rerender(
      <AgentChatEarlierMessagesBar
        pagination={{
          hasEarlier: true,
          nextBeforeMessageId: "m-10",
          loadingEarlier: true,
          earlierError: null,
        }}
        onLoadEarlier={onLoadEarlier}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("Loading earlier messages");

    rerender(
      <AgentChatEarlierMessagesBar
        pagination={{
          hasEarlier: true,
          nextBeforeMessageId: "m-10",
          loadingEarlier: false,
          earlierError: "Host disconnected",
        }}
        onLoadEarlier={onLoadEarlier}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("Host disconnected");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onLoadEarlier).toHaveBeenCalledTimes(2);
  });
});
