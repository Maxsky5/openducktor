import { expect, mock, test } from "bun:test";
import { WORKSPACE_SESSION_MANUAL_TITLE_LIMIT } from "@openducktor/contracts";
import { sideChatRow } from "@openducktor/frontend-core/sessions/side-chat-model";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { workspaceSessionRecord } from "@openducktor/frontend-core/test-support/workspace-session-fixtures";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { QueryProvider } from "@/test-utils/query-provider";
import { SideChatTitleActions } from "./side-chat-title-actions";

function renderActions({ used = true, readOnly = false, supported = true } = {}) {
  const request = Promise.withResolvers<undefined>();
  const update = mock(() => request.promise);
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      hasCapability: () => supported,
      client: { sideChatUpdateTitle: update },
    }),
  });
  const row = sideChatRow(
    {
      kind: "workspace_session",
      parent: { kind: "workspace_session", workspaceId: "workspace", sessionId: "parent" },
      record: workspaceSessionRecord("child", { generatedTitle: "Check signature" }),
      id: "child",
      used,
      readOnly,
    },
    undefined,
  );
  render(
    <QueryProvider connection={connection}>
      <SideChatTitleActions row={row} />
    </QueryProvider>,
  );
  return { request, update };
}

const actions = { name: "Side chat actions" };

test.each([{ used: false }, { readOnly: true }, { supported: false }])(
  "hides title actions for an unavailable side chat %o",
  (options) => {
    renderActions(options);
    expect(screen.queryByRole("button", actions)).toBeNull();
  },
);

test("Rename requires a new name, keeps the draft on failure and returns focus on save", async () => {
  const { request, update } = renderActions();
  const trigger = screen.getByRole("button", actions);
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
  const input = await screen.findByRole("textbox", { name: "Name" });
  await waitFor(() => expect(document.activeElement === input).toBe(true));
  expect(input.getAttribute("maxlength")).toBe(String(WORKSPACE_SESSION_MANUAL_TITLE_LIMIT));
  expect(screen.getByDisplayValue("Check signature")).toBe(input);
  const save = screen.getByRole("button", { name: "Save" });
  expect(save.hasAttribute("disabled")).toBe(true);
  fireEvent.change(input, { target: { value: "  " } });
  expect(save.hasAttribute("disabled")).toBe(true);
  fireEvent.change(input, { target: { value: " Verify tokens " } });
  fireEvent.click(save);
  await screen.findByRole("button", { name: "Saving…" });
  expect(input.closest("fieldset")?.disabled).toBe(true);
  expect(update).toHaveBeenCalledWith({
    workspaceId: "workspace",
    id: "child",
    action: "rename",
    title: "Verify tokens",
  });
  await act(async () => request.reject(new Error("Cannot save the name")));
  expect((await screen.findByRole("alert")).textContent).toContain("Cannot save the name");
  expect(screen.getByDisplayValue(" Verify tokens ", { trim: false })).toBe(input);
  update.mockResolvedValue(undefined);
  fireEvent.click(save);
  await waitFor(() => expect(document.activeElement === trigger).toBe(true));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.body.style.pointerEvents).toBe("");
});

test("Regenerate name reports the host error and leaves Rename available", async () => {
  const { request, update } = renderActions();
  const trigger = screen.getByRole("button", actions);
  fireEvent.pointerDown(trigger, { button: 0 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Regenerate name" }));
  await waitFor(() => expect(trigger.getAttribute("aria-busy")).toBe("true"));
  await waitFor(() => expect(document.activeElement === trigger).toBe(true), { timeout: 500 });
  fireEvent.keyDown(trigger, { key: "Enter" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(update).toHaveBeenCalledWith({
    workspaceId: "workspace",
    id: "child",
    action: "regenerate",
  });
  await act(async () => request.reject(new Error("Select a naming model.")));
  await waitFor(() => expect(trigger.getAttribute("aria-busy")).toBe("false"));
  expect(toast.getToasts()).toContainEqual(
    expect.objectContaining({ type: "error", description: "Select a naming model." }),
  );
  fireEvent.pointerDown(trigger, { button: 0 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
  expect(await screen.findByDisplayValue("Check signature")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});
