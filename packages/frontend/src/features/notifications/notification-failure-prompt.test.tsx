import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { withMockedToast } from "@/test-utils/mock-toast";
import type { NotificationDispatchFailure } from "@openducktor/frontend-core/notifications/notification-policy";
import { NotificationFailurePrompt } from "./notification-failure-prompt";

afterEach(cleanup);

const failure = (occurrenceId: string): NotificationDispatchFailure => ({
  channel: "os",
  kind: "agent.session_started",
  occurrenceId,
  workspaceId: "workspace-1",
  message: "Native notifications are unavailable.",
});

test("replaces coordination recovery with OS recovery for the same occurrence", async () => {
  await withMockedToast(async ({ toastErrorMock }) => {
    const onOpenSettings = mock(() => {});
    const onReload = mock(() => {});
    const view = render(
      <NotificationFailurePrompt
        failure={{ ...failure("same"), channel: "coordination" }}
        onOpenSettings={onOpenSettings}
        onReload={onReload}
      />,
    );
    view.rerender(
      <NotificationFailurePrompt
        failure={failure("same")}
        onOpenSettings={onOpenSettings}
        onReload={onReload}
      />,
    );
    expect(toastErrorMock).toHaveBeenCalledTimes(2);
    expect(toastErrorMock.mock.calls[1]?.[1]).toMatchObject({
      id: "notification-failure:os:same",
      action: { label: "Open settings", onClick: onOpenSettings },
    });
  });
});

describe("NotificationFailurePrompt", () => {
  test("shows permission denial as information with an action to open settings", async () => {
    await withMockedToast(async ({ toastErrorMock, toastInfoMock }) => {
      const onOpenSettings = mock(() => {});
      const view = render(
        <NotificationFailurePrompt
          failure={{ ...failure("permission-required"), osStatus: "denied" }}
          onOpenSettings={onOpenSettings}
          onReload={() => {}}
        />,
      );

      expect(toastErrorMock).not.toHaveBeenCalled();
      expect(toastInfoMock).toHaveBeenCalledWith(
        "OS notifications are not allowed",
        expect.objectContaining({
          description: "Native notifications are unavailable.",
          action: { label: "Open settings", onClick: onOpenSettings },
        }),
      );
      // SAFETY: The assertion above checks that the toast options contain this action.
      const options = toastInfoMock.mock.calls[0]?.[1] as { action: { onClick(): void } };
      options.action.onClick();
      expect(onOpenSettings).toHaveBeenCalledTimes(1);

      view.rerender(
        <NotificationFailurePrompt
          failure={{ ...failure("permission-required"), osStatus: "failed" }}
          onOpenSettings={onOpenSettings}
          onReload={() => {}}
        />,
      );
      expect(toastErrorMock).toHaveBeenCalledWith("OS notification failed", expect.anything());
    });
  });

  test("names the test button when the user has not chosen the permission yet", async () => {
    await withMockedToast(async ({ toastInfoMock }) => {
      render(
        <NotificationFailurePrompt
          failure={{
            ...failure("permission-prompt"),
            message: "OS notification permission is required.",
            osStatus: "denied",
            osPermission: "prompt",
          }}
          onOpenSettings={() => {}}
          onReload={() => {}}
        />,
      );

      expect(toastInfoMock).toHaveBeenCalledWith(
        "OS notifications are not allowed",
        expect.objectContaining({
          description:
            "OS notification permission is required. Select Test system notification in the Notifications settings.",
        }),
      );
    });
  });

  test("shows one actionable toast for each OS failure occurrence", async () => {
    await withMockedToast(async ({ toastErrorMock }) => {
      const onOpenSettings = mock(() => {});
      const onReload = mock(() => {});
      const firstFailure = failure("failure-1");
      const view = render(
        <NotificationFailurePrompt
          failure={firstFailure}
          onOpenSettings={onOpenSettings}
          onReload={onReload}
        />,
      );

      await waitFor(() => expect(toastErrorMock).toHaveBeenCalledTimes(1));
      view.rerender(
        <NotificationFailurePrompt
          failure={firstFailure}
          onOpenSettings={onOpenSettings}
          onReload={onReload}
        />,
      );
      expect(toastErrorMock).toHaveBeenCalledTimes(1);

      const options = toastErrorMock.mock.calls[0]?.[1];
      expect(options).toMatchObject({
        id: "notification-failure:os:failure-1",
        description: "Native notifications are unavailable.",
        action: { label: "Open settings" },
      });
      // SAFETY: The assertion above proves that the recorded toast options contain this action.
      const action = options as { action: { onClick(): void } };
      action.action.onClick();
      expect(onOpenSettings).toHaveBeenCalledTimes(1);

      view.rerender(
        <NotificationFailurePrompt
          failure={failure("failure-2")}
          onOpenSettings={onOpenSettings}
          onReload={onReload}
        />,
      );
      await waitFor(() => expect(toastErrorMock).toHaveBeenCalledTimes(2));
    });
  });

  test("offers a reload action for browser coordination failures", async () => {
    await withMockedToast(async ({ toastErrorMock }) => {
      const onOpenSettings = mock(() => {});
      const onReload = mock(() => {});
      render(
        <NotificationFailurePrompt
          failure={{ ...failure("coordination-failure"), channel: "coordination" }}
          onOpenSettings={onOpenSettings}
          onReload={onReload}
        />,
      );

      await waitFor(() => expect(toastErrorMock).toHaveBeenCalledTimes(1));
      const options = toastErrorMock.mock.calls[0]?.[1];
      expect(toastErrorMock.mock.calls[0]?.[0]).toBe("Browser notification coordination failed");
      expect(options).toMatchObject({
        id: "notification-failure:coordination:coordination-failure",
        action: { label: "Reload" },
      });
      // SAFETY: The assertion above proves that the recorded toast options contain this action.
      const action = options as { action: { onClick(): void } };
      action.action.onClick();
      expect(onReload).toHaveBeenCalledTimes(1);
      expect(onOpenSettings).not.toHaveBeenCalled();
    });
  });
});

test("offers reload when settings prevent notification delivery", async () => {
  await withMockedToast(async ({ toastErrorMock }) => {
    const onReload = mock(() => {});
    render(
      <NotificationFailurePrompt
        failure={{ ...failure("settings-failure"), channel: "settings" }}
        onOpenSettings={() => {}}
        onReload={onReload}
      />,
    );
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalledTimes(1));
    expect(toastErrorMock.mock.calls[0]?.[0]).toBe("Notification settings could not be loaded");
    expect(toastErrorMock.mock.calls[0]?.[1]).toMatchObject({
      action: { label: "Reload", onClick: onReload },
    });
  });
});
