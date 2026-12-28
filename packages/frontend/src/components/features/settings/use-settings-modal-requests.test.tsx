import { expect, test } from "bun:test";
import { act, render, renderHook } from "@testing-library/react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useSettingsModalRequests } from "./use-settings-modal-requests";

test("Settings returns to the Run details button when the shortcut closes its popover", () => {
  const view = render(
    <Popover defaultOpen>
      <PopoverTrigger>Run details</PopoverTrigger>
      <PopoverContent aria-label="Run details" tabIndex={-1}>
        Result
      </PopoverContent>
    </Popover>,
  );
  const hook = renderHook(useSettingsModalRequests);
  try {
    const trigger = view.getByRole("button", { name: "Run details" });
    view.getByRole("dialog", { name: "Run details" }).focus();
    act(() => hook.result.current.openSettings());
    expect(hook.result.current.activeRequest?.trigger === trigger).toBe(true);
  } finally {
    hook.unmount();
    view.unmount();
  }
});

test("a second open request keeps the open editor until it closes", () => {
  const hook = renderHook(useSettingsModalRequests);
  act(() => {
    hook.result.current.openSettings({
      deepLink: { kind: "repository-actions", workspaceId: "repo" },
    });
    hook.result.current.openSettings({ deepLink: { kind: "global", section: "notifications" } });
  });
  const editor = hook.result.current.activeRequest;
  expect(editor?.deepLink).toEqual({ kind: "repository-actions", workspaceId: "repo" });
  act(() => hook.result.current.openSettings());
  expect(hook.result.current.activeRequest).toBe(editor);
  act(() => hook.result.current.closeSettings());
  expect(hook.result.current.activeRequest).toBeNull();
  act(() => hook.result.current.openSettings());
  expect(hook.result.current.activeRequest?.id).not.toBe(editor?.id);
  hook.unmount();
});
