import { expect, mock, test } from "bun:test";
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

test("keeps the active editor and pairs only its open and close callbacks", () => {
  const first = mock((_open: boolean) => {});
  const second = mock((_open: boolean) => {});
  const hook = renderHook(useSettingsModalRequests);
  act(() => {
    hook.result.current.openSettings({
      onOpenChange: first,
      deepLink: { kind: "repository-actions", workspaceId: "repo" },
    });
    hook.result.current.openSettings({
      onOpenChange: second,
      deepLink: { kind: "global", section: "notifications" },
    });
  });
  const editor = hook.result.current.activeRequest;
  act(() => hook.result.current.openSettings({ onOpenChange: second }));
  expect(hook.result.current.activeRequest).toBe(editor);
  expect(second).not.toHaveBeenCalled();
  act(() => {
    hook.result.current.handleOpenChange(false);
    hook.result.current.handleOpenChange(false);
  });
  expect(first.mock.calls).toEqual([[true], [false]]);
  act(() => hook.result.current.openSettings({ onOpenChange: second }));
  expect(hook.result.current.activeRequest?.id).not.toBe(editor?.id);
  expect(second).toHaveBeenCalledWith(true);
  hook.unmount();
});
