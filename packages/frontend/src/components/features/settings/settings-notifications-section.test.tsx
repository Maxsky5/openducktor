import { createNotificationContextFixture } from "@/test-utils/shared-test-fixtures";
import { describe, expect, mock, test } from "bun:test";
import {
  AGENT_NOTIFICATION_KIND_VALUES,
  REMOTE_SESSION_PULL_REQUESTS_CAPABILITY,
  REMOTE_ROUTINES_CAPABILITY,
  REMOTE_SESSION_SNOOZE_CAPABILITY,
  RUNNER_NOTIFICATION_KIND_VALUES,
  RUNNER_RESOURCES_CAPABILITY,
  SESSION_NOTIFICATION_KIND_VALUES,
  TASK_NOTIFICATION_KIND_VALUES,
  type NotificationSettings,
  type NotificationOsCapability,
} from "@openducktor/contracts";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { workflowQueryKeys } from "@openducktor/frontend-core/queries/workflows";
import { builtinCompiledCatalogFixture } from "@openducktor/frontend-core/test-support/workflow-fixtures";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act, type ReactElement, useState } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import {
  NotificationContext,
  type NotificationContextValue,
} from "@/state/notifications/notification-context";
import { SettingsNotificationsSection } from "./settings-notifications-section";
import {
  notificationCueOptions,
  resolveNotificationCuePickerValue,
} from "./settings-notification-sound-options";
import { createCuelumeNotificationSoundAdapter } from "@/features/notifications/notification-delivery";
import { specPlanBuildWorkflow } from "@openducktor/workflows";
import { createSpecPlanBuildNotificationSettings } from "@openducktor/workflows/test-support";

function NotificationsHarness({ context }: { context: NotificationContextValue }): ReactElement {
  const [settings, setSettings] = useState(createSpecPlanBuildNotificationSettings);
  return (
    <QueryProvider>
      <NotificationContext.Provider value={context}>
        <SettingsNotificationsSection
          notifications={settings}
          disabled={false}
          onUpdateNotifications={(updater) => setSettings(updater)}
        />
      </NotificationContext.Provider>
    </QueryProvider>
  );
}

describe("SettingsNotificationsSection", () => {
  test.each([
    ["chime", "Success"],
    ["sparkle", "Success"],
    ["droplet", "Close"],
    ["bloom", "Open"],
    ["whisper", "Select"],
    ["tick", "Select"],
    ["press", "Tap"],
    ["release", "Tap"],
    ["toggle", "Toggle"],
    ["success", "Success"],
    ["error", "Error"],
    ["page", "Navigate"],
    ["loading", "Loading"],
    ["ready", "Ready"],
    ["pulse", "Tap"],
    ["scan", "Select"],
    ["arrival", "Navigate"],
  ] as const)("labels the saved %s sound %s", (cue, label) => {
    const value = resolveNotificationCuePickerValue(cue);
    expect(notificationCueOptions.find((option) => option.value === value)?.label).toBe(label);
  });

  test("shows saved sound aliases without rewriting them", async () => {
    const notifications = createSpecPlanBuildNotificationSettings();
    notifications.globalCue = "chime";
    notifications.kinds["agent.permission_requested"].sound = "whisper";
    const onUpdate = mock(
      (_updater: (current: NotificationSettings) => NotificationSettings) => {},
    );
    render(
      <QueryProvider>
        <NotificationContext.Provider value={createNotificationContextFixture()}>
          <SettingsNotificationsSection
            notifications={notifications}
            disabled={false}
            onUpdateNotifications={onUpdate}
          />
        </NotificationContext.Provider>
      </QueryProvider>,
    );
    await screen.findByText("Allow notifications to receive alerts outside the app.");
    expect(onUpdate).not.toHaveBeenCalled();
    for (const [name, label] of [
      ["Default sound", "Success"],
      ["Sound for Permission request", "Select"],
    ] as const) {
      const picker = screen.getByRole("button", { name });
      expect(picker.textContent).toBe(label);
      fireEvent.click(picker);
      const menu = screen.getByRole("dialog", { name: `${name} menu` });
      fireEvent.click(within(menu).getByRole("button", { name: label }));
    }
    expect(onUpdate).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("slider", { name: "Volume" }), { key: "ArrowRight" });
    const updated = onUpdate.mock.calls[0]?.[0](notifications);
    expect(updated?.globalCue).toBe("chime");
    expect(updated?.kinds["agent.permission_requested"].sound).toBe("whisper");
  });

  test.each(["prompt", "denied"] as const)(
    "shows %s permission guidance without a last OS error",
    async (permission) => {
      render(
        <NotificationsHarness
          context={createNotificationContextFixture({
            getCapability: async () => ({
              platform: "browser",
              supported: true,
              permission,
              canGuaranteeSilent: true,
              canOpenSystemSettings: false,
            }),
            deliveryFailure: {
              channel: "os",
              osStatus: "denied",
              kind: "agent.session_error",
              occurrenceId: "permission-required",
              workspaceId: "workspace-1",
              message: "Allow browser notifications.",
            },
          })}
        />,
      );

      expect(screen.queryByText(/Last system notification error/)).toBeNull();
      await screen.findByText(
        permission === "prompt" ? "Turn on system notifications" : "System notifications are off",
      );
      expect(
        screen.getByRole("button", { name: "Test system notification" }).hasAttribute("disabled"),
      ).toBe(false);
      expect(screen.queryByRole("button", { name: "Allow notifications" }) !== null).toBe(
        permission === "prompt",
      );
    },
  );

  // This flow renders the full form while the browser permission request settles.
  test.each(["granted", "denied", "prompt"] as const)(
    "requests browser permission without a test notification and shows the %s result",
    async (permission) => {
      const pending = Promise.withResolvers<NotificationOsCapability>();
      const requestPermission = mock(() => pending.promise);
      const testOs = mock(async () => ({ status: "shown" as const }));
      render(
        <NotificationsHarness
          context={createNotificationContextFixture({ requestPermission, testOs })}
        />,
      );
      const button = await screen.findByRole("button", { name: "Allow notifications" });
      expect(requestPermission).not.toHaveBeenCalled();
      fireEvent.click(button);
      expect(requestPermission).toHaveBeenCalledTimes(1);
      expect(button.hasAttribute("disabled")).toBe(true);
      expect(
        screen.getByRole("button", { name: "Test system notification" }).hasAttribute("disabled"),
      ).toBe(true);
      expect(
        screen.getByRole("button", { name: "Test in-app notification" }).hasAttribute("disabled"),
      ).toBe(true);
      expect(button.textContent).toContain("Waiting for permission");
      await act(async () => {
        pending.resolve({
          platform: "browser",
          supported: true,
          permission,
          canGuaranteeSilent: true,
          canOpenSystemSettings: false,
        });
        await pending.promise;
      });
      const title = {
        granted: "System notifications are on",
        denied: "System notifications are off",
        prompt: "Turn on system notifications",
      };
      await screen.findByText(title[permission]);
      if (permission === "prompt")
        await screen.findByText("Notification permission was not changed.");
      expect(screen.queryByRole("button", { name: "Allow notifications" }) !== null).toBe(
        permission === "prompt",
      );
      expect(testOs).not.toHaveBeenCalled();
      expect(
        screen.getByRole("button", { name: "Test system notification" }).hasAttribute("disabled"),
      ).toBe(false);
    },
    2_500,
  );

  // This flow renders the full form and retries a failed browser permission request.
  test("shows rejected and reported permission failures on consecutive attempts", async () => {
    const requestPermission = mock(async () => ({
      platform: "browser" as const,
      supported: true,
      permission: "prompt" as const,
      canGuaranteeSilent: true,
      canOpenSystemSettings: false,
      failureMessage: "Browser did not grant permission.",
    })).mockRejectedValueOnce(new Error("Browser permission request failed."));
    render(
      <NotificationsHarness context={createNotificationContextFixture({ requestPermission })} />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Allow notifications" }));
    await screen.findByText("Browser permission request failed.");
    const button = screen.getByRole("button", { name: "Allow notifications" });
    expect(button.hasAttribute("disabled")).toBe(false);
    fireEvent.click(button);
    await screen.findByText("Browser did not grant permission.");
    expect(
      screen.getByRole("button", { name: "Allow notifications" }).hasAttribute("disabled"),
    ).toBe(false);
    expect(requestPermission).toHaveBeenCalledTimes(2);
  }, 2_500);

  // This flow renders the full form and handles async permissions.
  test("labels the latest delivery failure separately from OS permission", async () => {
    const context = createNotificationContextFixture();
    const view = render(<NotificationsHarness context={context} />);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Test system notification" }).hasAttribute("disabled"),
      ).toBe(false),
    );
    for (const [channel, label] of [
      ["sound", "Last sound error"],
      ["coordination", "Last browser notification coordination error"],
      ["os", "Last system notification error"],
    ] as const) {
      view.rerender(
        <NotificationsHarness
          context={{
            ...context,
            deliveryFailure: {
              channel,
              kind: "agent.session_error",
              occurrenceId: "failed",
              workspaceId: "workspace-1",
              message: "Delivery detail",
            },
          }}
        />,
      );
      const failure = screen.getByRole("alert");
      expect(failure.textContent).toBe(`${label}: Delivery detail`);
      const permissionTitle = screen.getByText("Turn on system notifications");
      expect(permissionTitle.closest('[role="status"]')?.contains(failure)).toBe(false);
      if (channel !== "os") expect(screen.queryByText(/Last system notification error/)).toBeNull();
      expect(
        screen.getByRole("button", { name: "Test system notification" }).hasAttribute("disabled"),
      ).toBe(false);
    }
  }, 2_500);

  test("reports preview failure and clears it after a successful preview", async () => {
    let fail = true;
    render(
      <NotificationsHarness
        context={createNotificationContextFixture({
          previewCue: async () => {
            if (fail) throw new Error("Audio unavailable");
          },
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sound for Permission request" }));
    fireEvent.click(screen.getByRole("button", { name: "Preview Success" }));
    await screen.findByText(/Notification sound could not play: Audio unavailable/);
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Preview Success" }));
    await waitFor(() =>
      expect(screen.queryByText(/Notification sound could not play/) === null).toBe(true),
    );
    // This flow renders notification controls and handles async updates.
  }, 2_500);

  // This test renders the full notification form while its capability query settles.
  test("offers Windows system settings without a permission result", async () => {
    const openSystemSettings = mock(async () => {});
    render(
      <NotificationsHarness
        context={createNotificationContextFixture({
          getCapability: async () => ({
            platform: "electron",
            supported: true,
            permission: "not_applicable",
            canGuaranteeSilent: true,
            canOpenSystemSettings: true,
          }),
          openSystemSettings,
        })}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Open system settings" }));
    await waitFor(() => expect(openSystemSettings).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: "Allow notifications" })).toBeNull();
  }, 2_500);
  test("renders every notification kind and retains disabled row choices", async () => {
    render(<NotificationsHarness context={createNotificationContextFixture()} />);
    await screen.findByText("Allow notifications to receive alerts outside the app.");

    expect(screen.getAllByRole("switch")).toHaveLength(
      AGENT_NOTIFICATION_KIND_VALUES.length +
        SESSION_NOTIFICATION_KIND_VALUES.length +
        RUNNER_NOTIFICATION_KIND_VALUES.length +
        TASK_NOTIFICATION_KIND_VALUES.length +
        Object.keys(specPlanBuildWorkflow.notificationDefaults()).length,
    );
    const delivery = screen.getByRole("radiogroup", {
      name: "Delivery for Permission request",
    });
    expect(within(delivery).getByRole("radio", { name: "Both" }).getAttribute("data-state")).toBe(
      "checked",
    );
    fireEvent.click(within(delivery).getByRole("radio", { name: "System" }));
    expect(within(delivery).getByRole("radio", { name: "System" }).getAttribute("data-state")).toBe(
      "checked",
    );
    const idleSwitch = screen.getByRole("switch", { name: "Enable Session idle" });
    expect(idleSwitch.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(idleSwitch);
    expect(idleSwitch.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(idleSwitch);
    expect(idleSwitch.getAttribute("aria-checked")).toBe("false");
    expect(screen.getAllByText("Both").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Use global sound").length).toBeGreaterThan(0);
  });

  test("tests each channel only from an explicit button click", async () => {
    const getCapability = mock(async () => ({
      platform: "browser" as const,
      supported: true,
      permission: "prompt" as const,
      canGuaranteeSilent: true,
      canOpenSystemSettings: false,
      failureMessage: "Browser notification coordination failed: Lock snapshot failed.",
    }));
    const { promise: pendingInApp, resolve: finishInApp } = Promise.withResolvers<void>();
    const testInApp = mock(() => pendingInApp);
    const testOs = mock(async () => ({ status: "shown" as const }));
    render(
      <NotificationsHarness
        context={createNotificationContextFixture({ getCapability, testInApp, testOs })}
      />,
    );

    expect(testInApp).not.toHaveBeenCalled();
    expect(testOs).not.toHaveBeenCalled();
    await waitFor(() => expect(getCapability).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Test in-app notification" }));
    await waitFor(() => expect(testInApp).toHaveBeenCalledTimes(1));
    const testOsButton = screen.getByRole("button", { name: "Test system notification" });
    expect(testOsButton.hasAttribute("disabled")).toBe(true);
    expect(
      screen.getByRole("button", { name: "Test in-app notification" }).hasAttribute("disabled"),
    ).toBe(true);
    await act(async () => {
      finishInApp();
      await pendingInApp;
    });
    await waitFor(() => expect(testOsButton.hasAttribute("disabled")).toBe(false));
    fireEvent.click(testOsButton);
    await waitFor(() => expect(testOs).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(getCapability).toHaveBeenCalledTimes(2));
    // This flow renders notification controls and handles async updates.
  }, 2_500);

  // This test renders the full notification form through two capability states.
  test("opens system settings and rechecks denied Electron notification permission", async () => {
    const openSystemSettings = mock(async () => {});
    let capabilityChecks = 0;
    const getCapability = mock(async () => {
      capabilityChecks += 1;
      return {
        platform: "electron" as const,
        supported: true,
        permission: capabilityChecks === 1 ? ("denied" as const) : ("granted" as const),
        canGuaranteeSilent: true,
        canOpenSystemSettings: true,
      };
    });
    const testOs = mock(async () => ({ status: "shown" as const }));
    render(
      <NotificationsHarness
        context={createNotificationContextFixture({
          getCapability,
          openSystemSettings,
          testOs,
        })}
      />,
    );

    const description = await screen.findByText(
      "OS notifications are disabled in system settings. Allow OpenDucktor notifications to receive alerts outside the app.",
    );
    const permissionAlert = description.closest("[role='alert']");
    expect(permissionAlert).not.toBeNull();
    expect(permissionAlert?.textContent).toContain("System notifications are off");
    const testOsButton = screen.getByRole("button", { name: "Test system notification" });
    expect(testOsButton.hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Open system settings" }));
    await waitFor(() => expect(openSystemSettings).toHaveBeenCalledTimes(1));

    fireEvent.click(testOsButton);
    await waitFor(() => expect(testOs).toHaveBeenCalledTimes(1));
    const enabledDescription = await screen.findByText(
      "OS notifications are enabled. OpenDucktor can send alerts outside the app.",
    );
    const permissionStatus = enabledDescription.closest("[role='status']");
    expect(permissionStatus).not.toBeNull();
    expect(permissionStatus?.textContent).toContain("System notifications are on");
    expect(screen.getByRole("button", { name: "Open system settings" })).toBeDefined();
    expect(getCapability).toHaveBeenCalledTimes(2);
  }, 2_500);

  test("uses a slider for volume", async () => {
    render(<NotificationsHarness context={createNotificationContextFixture()} />);

    const volume = screen.getByRole("slider", { name: "Volume" });
    expect(volume.getAttribute("aria-valuenow")).toBe("30");

    fireEvent.keyDown(volume, { key: "ArrowRight" });
    expect(volume.getAttribute("aria-valuenow")).toBe("31");
  });

  // This flow renders the full form, previews every sound, and changes row and global selections.
  test("offers distinct sounds and previews them without selecting a row sound", async () => {
    const play = mock((_sound?: string, _options?: { volume?: number }) => {});
    const adapter = createCuelumeNotificationSoundAdapter(play);
    const previewCue = mock(adapter.play);
    render(<NotificationsHarness context={createNotificationContextFixture({ previewCue })} />);

    await screen.findByText("Allow notifications to receive alerts outside the app.");
    const soundPicker = screen.getByRole("button", { name: "Sound for Permission request" });
    expect(soundPicker.textContent).toBe("Open");

    await act(async () => {
      fireEvent.click(soundPicker);
    });
    const menu = screen.getByRole("dialog", { name: "Sound for Permission request menu" });
    const previews = within(menu).getAllByRole("button", { name: /^Preview / });
    expect(previews.filter((button) => !button.hasAttribute("disabled"))).toHaveLength(11);
    for (const button of previews) {
      if (button.hasAttribute("disabled")) continue;
      await act(async () => fireEvent.click(button));
      const label = button.getAttribute("aria-label");
      if (label !== "Preview Use global sound") {
        expect(play.mock.calls.at(-1)?.[0]).toBe(label?.slice("Preview ".length).toLowerCase());
      }
    }
    const sounds = play.mock.calls.map(([sound]) => sound);
    // Inherit previews the global Success sound; each other choice plays a distinct cue.
    expect(sounds[0]).toBe("success");
    expect(new Set(sounds.slice(1)).size).toBe(10);
    expect(play.mock.calls.every(([, options]) => options?.volume === 0.3)).toBe(true);
    expect(soundPicker.textContent).toBe("Open");
    expect(
      within(menu).getByRole("button", { name: "Preview No sound" }).hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(within(menu).getByRole("button", { name: "No sound" }));
    expect(soundPicker.textContent).toBe("No sound");
    fireEvent.click(soundPicker);
    fireEvent.click(screen.getByRole("button", { name: "Use global sound" }));
    expect(soundPicker.textContent).toBe("Use global sound");
    fireEvent.click(soundPicker);
    fireEvent.click(screen.getByRole("button", { name: "Error" }));
    expect(soundPicker.textContent).toBe("Error");
    const globalPicker = screen.getByRole("button", { name: "Default sound" });
    fireEvent.click(globalPicker);
    fireEvent.click(screen.getByRole("button", { name: "Tap" }));
    expect(globalPicker.textContent).toBe("Tap");
    expect(soundPicker.textContent).toBe("Error");
  }, 2_500);

  const renderSnoozeSettings = (
    notifications: NotificationSettings,
    {
      snoozeSupported = true,
      pullRequestsSupported = true,
      resourcesSupported = true,
      routinesSupported = true,
    }: {
      snoozeSupported?: boolean;
      pullRequestsSupported?: boolean;
      resourcesSupported?: boolean;
      routinesSupported?: boolean;
    } = {},
  ) => {
    const onUpdate = mock(
      (_updater: (current: NotificationSettings) => NotificationSettings) => {},
    );
    const connection = createTestClientConnection({
      host: createTestHostConnection({
        hasCapability: (capability) =>
          (snoozeSupported || capability !== REMOTE_SESSION_SNOOZE_CAPABILITY) &&
          (routinesSupported || capability !== REMOTE_ROUTINES_CAPABILITY) &&
          (pullRequestsSupported || capability !== REMOTE_SESSION_PULL_REQUESTS_CAPABILITY) &&
          (resourcesSupported || capability !== RUNNER_RESOURCES_CAPABILITY),
      }),
    });
    connection.queryClient.setQueryData(workflowQueryKeys.catalog, builtinCompiledCatalogFixture);
    render(
      <QueryProvider connection={connection}>
        <NotificationContext.Provider value={createNotificationContextFixture()}>
          <SettingsNotificationsSection
            notifications={notifications}
            disabled={false}
            onUpdateNotifications={onUpdate}
          />
        </NotificationContext.Provider>
      </QueryProvider>,
    );
    return onUpdate;
  };

  test("saves the Routine rule in its own field, only on a host with Routines", async () => {
    const notifications = createSpecPlanBuildNotificationSettings();
    const onUpdate = renderSnoozeSettings(notifications);
    fireEvent.click(await screen.findByRole("switch", { name: "Enable Routine missed or failed" }));
    const [disable] = onUpdate.mock.calls.map(([updater]) => updater(notifications));
    expect(disable?.routineProblem).toEqual({ enabled: false, target: "both", sound: "inherit" });
    cleanup();

    renderSnoozeSettings(notifications, { routinesSupported: false });
    await screen.findByText("Allow notifications to receive alerts outside the app.");
    expect(screen.queryByText("Routine missed or failed")).toBeNull();
  });

  test("lists Snooze ended with agent activity and saves it in its own field", async () => {
    const notifications = createSpecPlanBuildNotificationSettings();
    const onUpdate = renderSnoozeSettings(notifications);
    await screen.findByText("Allow notifications to receive alerts outside the app.");

    const agentActivity = screen.getByRole("heading", { name: "Agent activity" }).parentElement;
    if (!agentActivity) throw new Error("Expected the Agent activity section.");
    expect(within(agentActivity).getByText("Snooze ended")).toBeTruthy();
    expect(
      within(agentActivity).getByText("A snoozed session wakes at its set time."),
    ).toBeTruthy();
    const enabled = screen.getByRole("switch", { name: "Enable Snooze ended" });
    expect(enabled.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(enabled);
    fireEvent.click(
      within(screen.getByRole("radiogroup", { name: "Delivery for Snooze ended" })).getByRole(
        "radio",
        { name: "In-app" },
      ),
    );
    const [disable, inApp] = onUpdate.mock.calls.map(([updater]) => updater(notifications));
    expect(disable?.snoozeEnded).toEqual({ enabled: false, target: "both", sound: "inherit" });
    expect(inApp?.snoozeEnded).toEqual({ enabled: true, target: "in_app", sound: "inherit" });
    expect(disable?.kinds).toEqual(notifications.kinds);
    expect(Object.keys(inApp?.kinds ?? {})).not.toContain("session.snooze_ended");
  });

  test.each([
    ["a host without session snoozes", false, true],
    ["settings without the Snooze ended field", true, false],
  ])("hides Snooze ended for %s", async (_name, snoozeSupported, hasField) => {
    const notifications = createSpecPlanBuildNotificationSettings();
    if (!hasField) delete notifications.snoozeEnded;
    renderSnoozeSettings(notifications, { snoozeSupported });
    await screen.findByText("Allow notifications to receive alerts outside the app.");
    expect(screen.getByRole("switch", { name: "Enable Session idle" })).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "Enable Snooze ended" })).toBeNull();
    expect(screen.queryByText("Snooze ended")).toBeNull();
  });

  test("lists the session pull request rules in the pull request sync group", async () => {
    const notifications = createSpecPlanBuildNotificationSettings();
    const onUpdate = renderSnoozeSettings(notifications);
    await screen.findByText("Allow notifications to receive alerts outside the app.");

    const sync = screen.getByRole("heading", { name: "Pull request sync" }).parentElement;
    if (!sync) throw new Error("Expected the Pull request sync section.");
    expect(within(sync).getByText("Session archived")).toBeTruthy();
    expect(within(sync).getByText("Session not archived")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Enable Session archived" }));
    const [disable] = onUpdate.mock.calls.map(([updater]) => updater(notifications));
    expect(disable?.sessionAutoArchived).toEqual({
      enabled: false,
      target: "in_app",
      sound: "inherit",
    });
    expect(disable?.sessionAutoArchiveBlocked).toEqual({
      enabled: true,
      target: "both",
      sound: "inherit",
    });
  });

  test("saves the runner resource rule in its own field", async () => {
    const notifications = createSpecPlanBuildNotificationSettings();
    const onUpdate = renderSnoozeSettings(notifications);
    const enabled = await screen.findByRole("switch", {
      name: "Enable Runner low on memory or disk",
    });
    expect(enabled.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(enabled);
    const [disable] = onUpdate.mock.calls.map(([updater]) => updater(notifications));
    expect(disable?.runnerResourcesLow).toEqual({
      enabled: false,
      target: "in_app",
      sound: "inherit",
    });
    expect(disable?.kinds).toEqual(notifications.kinds);
  });

  test.each([
    ["a host without runner resources", false, true],
    ["settings without its field", true, false],
  ])("hides the runner resource rule for %s", async (_name, resourcesSupported, hasField) => {
    const notifications = createSpecPlanBuildNotificationSettings();
    if (!hasField) delete notifications.runnerResourcesLow;
    renderSnoozeSettings(notifications, { resourcesSupported });
    await screen.findByText("Allow notifications to receive alerts outside the app.");
    expect(screen.queryByText("Runner low on memory or disk")).toBeNull();
  });

  test("hides the session pull request rules for a host without session pull requests", async () => {
    renderSnoozeSettings(createSpecPlanBuildNotificationSettings(), {
      pullRequestsSupported: false,
    });
    await screen.findByText("Allow notifications to receive alerts outside the app.");
    expect(screen.getByRole("switch", { name: "Enable Task not closed" })).toBeTruthy();
    expect(screen.queryByText("Session archived")).toBeNull();
    expect(screen.queryByText("Session not archived")).toBeNull();
  });
});
